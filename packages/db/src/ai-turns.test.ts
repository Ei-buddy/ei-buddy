import { randomUUID } from 'node:crypto'
import { AI_TURN_OUTCOMES, recordAiTurn, type ModelPrice, type NewAiTurn } from '@na-regua/core'
import postgres, { type Sql } from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createAiTurnRepository } from './ai-turn-repository.js'
import { migrate } from './migrate.js'
import { cnpjDeTeste, conectarComoAplicacao, type ConexaoDeAplicacao } from './test-support.js'
import { withPlatformScope, withTenant } from './tenant.js'

/**
 * Turnos do Buddy no banco — NR-308, FR-017 a FR-019.
 *
 * Pulada sem `DATABASE_URL`. As consultas usam o papel COMUM: superusuario
 * ignora RLS, e o teste de isolamento nao provaria nada.
 */

const DATABASE_URL = process.env.DATABASE_URL
const MIGRATION_URL = process.env.DATABASE_MIGRATION_URL ?? DATABASE_URL

const agora = new Date('2026-12-22T12:00:00.000Z')

type Linha = {
  id: string
  company_id: string
  model: string
  steps: number
  input_tokens: number
  cached_input_tokens: number
  output_tokens: number
  cost_usd_micros: string | null
  outcome: string
}

describe.skipIf(!DATABASE_URL)('turnos do Buddy — NR-308', () => {
  let admin: Sql
  let sql: Sql
  let aplicacao: ConexaoDeAplicacao
  let empresaA: string
  let empresaB: string

  async function criarEmpresa(cnpj: string, nome: string): Promise<string> {
    const id = randomUUID()
    await withTenant(
      sql,
      id,
      (tx) => tx`
        INSERT INTO companies (id, legal_name, cnpj, email, phone)
        VALUES (${id}, ${nome}, ${cnpj}, ${`c@${cnpj}.local`}, ${'41999990000'})
      `,
    )
    return id
  }

  function turno(over: Partial<NewAiTurn> = {}): NewAiTurn {
    return {
      companyId: empresaA,
      channel: 'whatsapp',
      model: 'openai/gpt-6-luna',
      steps: 3,
      inputTokens: 700,
      cachedInputTokens: 450,
      outputTokens: 7,
      costUsdMicros: 33,
      durationMs: 1200,
      outcome: 'answered',
      occurredAt: agora,
      ...over,
    }
  }

  const linhasDe = (empresa: string) =>
    withTenant(sql, empresa, (tx) => tx<Linha[]>`SELECT * FROM ai_turns ORDER BY occurred_at, id`)

  beforeAll(async () => {
    await migrate(MIGRATION_URL!)
    admin = postgres(MIGRATION_URL!, { max: 1, onnotice: () => undefined })
    aplicacao = await conectarComoAplicacao(admin, MIGRATION_URL!)
    sql = aplicacao.sql
    empresaA = await criarEmpresa(cnpjDeTeste('3'), 'Loja A dos turnos')
    empresaB = await criarEmpresa(cnpjDeTeste('4'), 'Loja B dos turnos')
  }, 60_000)

  afterAll(async () => {
    for (const empresa of [empresaA, empresaB].filter(Boolean)) {
      await withTenant(sql, empresa, async (tx) => {
        await tx`DELETE FROM ai_turns`
        await tx`DELETE FROM companies`
      })
    }
    await aplicacao?.encerrar()
    await admin?.end({ timeout: 5 })
  })

  it('uma loja nao ve o turno da outra, e sem empresa no contexto nada e lido', async () => {
    const turnos = createAiTurnRepository(sql)
    await turnos.record(turno({ companyId: empresaA, inputTokens: 1_001 }))
    await turnos.record(turno({ companyId: empresaB, inputTokens: 2_002 }))

    expect((await linhasDe(empresaA)).map((l) => l.input_tokens)).toEqual([1_001])
    expect((await linhasDe(empresaB)).map((l) => l.input_tokens)).toEqual([2_002])
    await expect(withPlatformScope(sql, (tx) => tx`SELECT * FROM ai_turns`)).rejects.toThrow()
  })

  it('o banco recusa gravar turno em nome de outra loja', async () => {
    await expect(
      withTenant(
        sql,
        empresaA,
        (tx) => tx`
          INSERT INTO ai_turns (company_id, occurred_at, channel, model, steps, input_tokens,
                                cached_input_tokens, output_tokens, duration_ms, outcome)
          VALUES (${empresaB}, ${agora}, 'app', 'm', 1, 1, 0, 1, 1, 'answered')
        `,
      ),
    ).rejects.toThrow(/row-level security/)
  })

  it('mudar o preco nao altera o turno que ja foi gravado', async () => {
    const preco = (dia: string, entrada: number): ModelPrice => ({
      model: 'openai/teste-de-preco',
      effectiveFrom: new Date(dia),
      inputUsdMicrosPerMillion: entrada,
      cachedInputUsdMicrosPerMillion: 0,
      outputUsdMicrosPerMillion: 0,
    })
    const antiga = [preco('2026-01-01', 1_000_000)]
    const nova = [...antiga, preco('2026-12-22T12:00:01.000Z', 5_000_000)]
    const gravar = (prices: readonly ModelPrice[], now: Date) =>
      recordAiTurn(
        { aiTurns: createAiTurnRepository(sql), prices },
        { companyId: empresaA, userId: 'u', role: 'owner', channel: 'app', requestId: 'r', now },
        {
          usage: {
            model: 'openai/teste-de-preco',
            steps: 1,
            inputTokens: 100,
            cachedInputTokens: 0,
            outputTokens: 0,
            isComplete: true,
          },
          outcome: 'answered',
          durationMs: 1,
        },
      )

    await gravar(antiga, agora)
    await gravar(nova, new Date(agora.getTime() + 1_000))

    const custos = (await linhasDe(empresaA))
      .filter((l) => l.model === 'openai/teste-de-preco')
      .map((l) => l.cost_usd_micros)
    expect(custos).toEqual(['100', '500'])
  })

  it('modelo sem preco fica nulo no banco, com os tokens gravados', async () => {
    await createAiTurnRepository(sql).record(
      turno({ model: 'openai/sem-preco', costUsdMicros: null }),
    )
    const linha = (await linhasDe(empresaA)).find((l) => l.model === 'openai/sem-preco')
    expect(linha).toMatchObject({
      steps: 3,
      input_tokens: 700,
      cached_input_tokens: 450,
      output_tokens: 7,
      cost_usd_micros: null,
    })
  })

  it('aceita todos os desfechos de core, e nenhum outro', async () => {
    const turnos = createAiTurnRepository(sql)
    for (const outcome of AI_TURN_OUTCOMES) await turnos.record(turno({ outcome }))
    const gravados = new Set((await linhasDe(empresaA)).map((l) => l.outcome))
    expect(gravados).toEqual(new Set(AI_TURN_OUTCOMES))

    await expect(turnos.record(turno({ outcome: 'outro' as never }))).rejects.toThrow(/outcome/)
  })

  /* Coluna de texto nova reprova ate alguem provar que ela nao leva conversa. */
  it('so canal, modelo e desfecho sao texto', async () => {
    const colunas = await admin<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'ai_turns'
         AND data_type NOT IN ('uuid', 'integer', 'bigint', 'timestamp with time zone')
       ORDER BY column_name
    `
    expect(colunas.map((c) => c.column_name)).toEqual(['channel', 'model', 'outcome'])
  })
})
