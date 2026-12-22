import { randomUUID } from 'node:crypto'
import { createAgentRuntime, processMessage } from '@na-regua/agent'
import {
  criarLojaDeTeste,
  roteiroDoModelo,
  type EtapaRoteirizada,
} from '@na-regua/agent/test-support'
import {
  closeConnection,
  createAiTurnRepository,
  createConfirmationStore,
  createConversationStore,
  getClient,
  migrate,
  withTenant,
} from '@na-regua/db'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

/**
 * O custo do Buddy, do modelo ao banco — NR-308, spec 014 US5.
 *
 * Agent real do Mastra com modelo dublê, e Postgres de verdade. Prova o que as
 * suites de `agent` e de `db` nao veem separadas: o que fica gravado depois de
 * uma conversa, e que nada do texto dela foi junto.
 *
 * Sem `DATABASE_URL` a suite e pulada.
 */

const DATABASE_URL = process.env.DATABASE_URL
const MIGRATION_URL = process.env.DATABASE_MIGRATION_URL ?? DATABASE_URL

const AGORA = new Date('2026-12-22T12:00:00.000Z')

const TRES_ETAPAS: readonly EtapaRoteirizada[] = [
  {
    tool: 'check_stock',
    args: { query: 'café' },
    usage: { inputTokens: 10_000, cachedInputTokens: 0, outputTokens: 50 },
  },
  {
    tool: 'check_stock',
    args: { query: 'café' },
    usage: { inputTokens: 11_000, cachedInputTokens: 9_000, outputTokens: 60 },
  },
  {
    texto: 'Marcador da resposta: tem café.',
    usage: { inputTokens: 12_000, cachedInputTokens: 10_000, outputTokens: 70 },
  },
]

describe.skipIf(!DATABASE_URL)('custo do Buddy gravado por loja — NR-308', () => {
  const empresa = randomUUID()
  const usuario = randomUUID()
  const sql = () => getClient(DATABASE_URL!)

  const linhas = () =>
    withTenant(
      sql(),
      empresa,
      /* O papel do banco local e superusuario e ignora RLS: o filtro e explicito. */
      (tx) => tx<Record<string, unknown>[]>`
        SELECT * FROM ai_turns WHERE company_id = ${empresa} ORDER BY occurred_at
      `,
    )

  /* Runtime novo a cada chamada: e o que sobra de um reinicio da api. */
  function falar(etapas: readonly EtapaRoteirizada[], texto: string, modelo = 'openai/gpt-6-luna') {
    const runtime = createAgentRuntime({
      model: roteiroDoModelo(etapas, modelo).modelo,
      useCases: criarLojaDeTeste().useCases,
      confirmations: createConfirmationStore(sql()),
      conversations: createConversationStore(sql()),
      aiTurns: createAiTurnRepository(sql()),
    })
    return processMessage(runtime, {
      text: texto,
      requestId: 'req-e2e',
      now: AGORA,
      channel: 'app',
      ctx: {
        companyId: empresa,
        userId: usuario,
        role: 'owner',
        channel: 'app',
        requestId: 'req-e2e',
        now: AGORA,
      },
    })
  }

  beforeAll(async () => {
    await migrate(MIGRATION_URL!)
    const cnpj = `5${Date.now()}`
    await withTenant(
      sql(),
      empresa,
      (tx) => tx`
        INSERT INTO companies (id, legal_name, cnpj, email, phone)
        VALUES (${empresa}, 'Loja do custo', ${cnpj}, ${`c@${cnpj}.local`}, '41999990000')
      `,
    )
  }, 90_000)

  afterAll(async () => {
    await closeConnection()
  })

  it('tres etapas viram uma linha com a soma, e o texto da conversa nao vai junto', async () => {
    const resposta = await falar(TRES_ETAPAS, 'Marcador da pergunta: tem café?')
    expect(resposta.text).toContain('Marcador da resposta')

    await vi.waitFor(async () => expect(await linhas()).toHaveLength(1), { timeout: 5_000 })
    const [linha] = await linhas()
    expect(linha).toMatchObject({
      company_id: empresa,
      channel: 'app',
      model: 'openai/gpt-6-luna',
      steps: 3,
      input_tokens: 33_000,
      cached_input_tokens: 19_000,
      output_tokens: 180,
      cost_usd_micros: '1680',
      outcome: 'answered',
    })
    expect(JSON.stringify(linha)).not.toMatch(/Marcador|café/)
  })

  it('depois de um reinicio o total continua la, e modelo sem preco nao vira zero', async () => {
    await closeConnection()
    await falar([{ texto: 'Oi!' }], 'oi', 'openai/modelo-novo')

    await vi.waitFor(async () => expect(await linhas()).toHaveLength(2), { timeout: 5_000 })
    const custos = (await linhas()).map((l) => [l['model'], l['cost_usd_micros']])
    expect(custos).toEqual(
      expect.arrayContaining([
        ['openai/gpt-6-luna', '1680'],
        ['openai/modelo-novo', null],
      ]),
    )
  })
})
