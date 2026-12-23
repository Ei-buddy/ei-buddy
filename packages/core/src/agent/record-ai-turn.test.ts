import { describe, expect, it } from 'vitest'
import type { ExecutionContext } from '../context.js'
import type { AiTurnUsage, NewAiTurn } from '../ports/ai-turns.js'
import { calculateAiCostUsdMicros, findModelPrice, type ModelPrice } from './model-price.js'
import { recordAiTurn } from './record-ai-turn.js'

const ctx: ExecutionContext = {
  companyId: 'emp-A',
  userId: 'user-A',
  role: 'owner',
  channel: 'whatsapp',
  requestId: 'req-1',
  now: new Date('2026-12-22T12:00:00.000Z'),
}

function usage(over: Partial<AiTurnUsage> = {}): AiTurnUsage {
  return {
    model: 'openai/gpt-6-luna',
    steps: 3,
    inputTokens: 20_000,
    cachedInputTokens: 15_000,
    outputTokens: 300,
    isComplete: true,
    ...over,
  }
}

async function gravar(over: Partial<AiTurnUsage> = {}, now = ctx.now): Promise<NewAiTurn> {
  const gravados: NewAiTurn[] = []
  await recordAiTurn(
    { aiTurns: { record: async (t) => void gravados.push(t) } },
    { ...ctx, now },
    { usage: usage(over), outcome: 'answered', durationMs: 1234.56 },
  )
  expect(gravados).toHaveLength(1)
  return gravados[0]!
}

describe('recordAiTurn', () => {
  it('cobra o cache pelo preco dele, sem cobrar os mesmos tokens duas vezes', async () => {
    /* 5.000 x 0,10 + 15.000 x 0,01 + 300 x 0,50, em milionesimos de dolar. */
    expect((await gravar()).costUsdMicros).toBe(500 + 150 + 150)
  })

  it('usa o preco do modelo do turno', async () => {
    const turno = await gravar({ model: 'openai/gpt-5.4-mini' })
    expect(turno.costUsdMicros).toBe(3_750 + 1_125 + 1_350)
  })

  it('modelo sem preco grava os tokens e deixa o custo nulo, nunca zero', async () => {
    const turno = await gravar({ model: 'openai/modelo-novo' })
    expect(turno).toMatchObject({
      inputTokens: 20_000,
      cachedInputTokens: 15_000,
      outputTokens: 300,
      costUsdMicros: null,
    })
  })

  it('consumo incompleto deixa o custo nulo, em vez de cobrar so a parte conhecida', async () => {
    expect((await gravar({ isComplete: false })).costUsdMicros).toBeNull()
  })

  it('antes do inicio da vigencia nao ha preco', async () => {
    const turno = await gravar({}, new Date('2026-11-15T23:59:59.999Z'))
    expect(turno.costUsdMicros).toBeNull()
  })

  it('leva empresa, autor, canal e hora do contexto', async () => {
    expect(await gravar()).toEqual({
      companyId: 'emp-A',
      actorId: 'user-A',
      channel: 'whatsapp',
      model: 'openai/gpt-6-luna',
      steps: 3,
      inputTokens: 20_000,
      cachedInputTokens: 15_000,
      outputTokens: 300,
      costUsdMicros: 800,
      durationMs: 1235,
      outcome: 'answered',
      occurredAt: ctx.now,
    })
  })
})

describe('preco do modelo', () => {
  const linha = (dia: string, entrada: number): ModelPrice => ({
    model: 'openai/m',
    effectiveFrom: new Date(`${dia}T00:00:00.000Z`),
    inputUsdMicrosPerMillion: entrada,
    cachedInputUsdMicrosPerMillion: 0,
    outputUsdMicrosPerMillion: 0,
  })
  const tabela = [linha('2027-02-01', 200_000), linha('2027-01-01', 100_000)]

  it.each([
    ['2026-12-31T23:59:59.999Z', undefined],
    ['2027-01-01T00:00:00.000Z', 100_000],
    ['2027-01-31T23:59:59.999Z', 100_000],
    ['2027-02-01T00:00:00.000Z', 200_000],
  ])('em %s vale %s, em qualquer ordem da tabela', (quando, esperado) => {
    const preco = findModelPrice('openai/m', new Date(quando), tabela)
    expect(preco?.inputUsdMicrosPerMillion).toBe(esperado)
  })

  it('o mesmo nome em outro provedor nao herda o preco', () => {
    expect(findModelPrice('azure/m', new Date('2027-03-01T00:00:00.000Z'), tabela)).toBeUndefined()
  })

  it('o custo e sempre inteiro e difere do exato por no maximo meio milionesimo', () => {
    const preco: ModelPrice = {
      ...linha('2027-01-01', 750_000),
      cachedInputUsdMicrosPerMillion: 75_000,
      outputUsdMicrosPerMillion: 4_500_000,
    }
    for (let entrada = 0; entrada <= 120; entrada += 1) {
      for (let cache = 0; cache <= entrada; cache += 7) {
        const custo = calculateAiCostUsdMicros(
          { inputTokens: entrada, cachedInputTokens: cache, outputTokens: 3 },
          preco,
        )
        const exato = (entrada - cache) * 750_000 + cache * 75_000 + 3 * 4_500_000
        expect(Number.isInteger(custo)).toBe(true)
        expect(Math.abs(custo * 1_000_000 - exato)).toBeLessThanOrEqual(500_000)
      }
    }
  })
})
