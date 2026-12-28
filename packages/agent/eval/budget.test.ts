import { findModelPrice, type ModelPrice } from '@na-regua/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { roteiroDoModelo } from '../src/test-support/mock-model.js'
import {
  DEFAULT_LIMIT_USD_MICROS,
  estimateRun,
  MAX_CALLS_PER_MESSAGE,
  RunBudget,
  WORST_USAGE_PER_MESSAGE,
} from './budget.js'
import { EVAL_CASES } from './cases/index.js'
import { EvalChat } from './chat.js'
import type { EvalCase } from './eval-case.js'

const LUNA = 'openai/gpt-6-luna'
const TODAY = new Date('2026-12-22T12:00:00.000Z')
const price = findModelPrice(LUNA, TODAY) as ModelPrice

const oneMessage: EvalCase = {
  id: 'query-x',
  group: 'query',
  title: 'x',
  maxMessages: 1,
  recordings: [],
  run: async (chat) => void (await chat.say('quanto tem de café?')),
}

function usage(inputTokens: number, outputTokens: number, isComplete = true) {
  return { model: LUNA, steps: 1, inputTokens, cachedInputTokens: 0, outputTokens, isComplete }
}

afterEach(() => vi.unstubAllGlobals())

describe('estimativa', () => {
  it('multiplica as mensagens por 3 execuções e pelo preço do modelo', () => {
    const twoMessages = { ...oneMessage, maxMessages: 2 }
    /* 44.000 x 0,10 + 280 x 0,50 = 4.540 milionésimos por mensagem. */
    expect(estimateRun([oneMessage, twoMessages], price)).toMatchObject({
      cases: 2,
      executions: 6,
      messages: 9,
      expectedUsdMicros: 9 * 4_540,
    })
  })
})

describe('limite', () => {
  it('nunca passa do limite, seja qual for o consumo dentro do pior caso', () => {
    const { inputTokens, outputTokens } = WORST_USAGE_PER_MESSAGE
    for (const share of [0.01, 0.2, 0.5, 0.99, 1]) {
      for (const limit of [45_000, 100_000, 1_000_000, 5_000_000]) {
        const budget = new RunBudget(limit, price)
        let spent = 0
        while (budget.canAfford(1)) {
          spent += budget.settle(usage(inputTokens * share, outputTokens * share))
        }
        expect(spent).toBeGreaterThan(0)
        expect(spent).toBeLessThanOrEqual(limit)
      }
    }
  })

  it('consumo desconhecido ocupa o limite pelo pior caso', () => {
    const budget = new RunBudget(100_000, price)
    expect(budget.canAfford(2)).toBe(true)
    expect(budget.settle(undefined)).toBe(0)
    expect(budget.canAfford(2)).toBe(false)

    const partial = new RunBudget(100_000, price)
    partial.settle(usage(10_000, 0, false))
    expect(partial.canAfford(2)).toBe(false)
  })
})

describe('o pior caso é mesmo o pior', () => {
  const chatWith = (model: ConstructorParameters<typeof EvalChat>[1]['model']) =>
    new EvalChat(oneMessage, {
      model,
      budget: new RunBudget(5_000_000, price),
      messageTimeoutMs: 30_000,
    })

  it('um modelo que erra toda etapa não passa do número de chamadas previsto', async () => {
    const emptyThenTool = [{ texto: '' }, { tool: 'check_stock', args: { query: 'café' } }]
    const { modelo, chamadas } = roteiroDoModelo(
      Array.from({ length: 20 }, () => emptyThenTool).flat(),
    )
    await chatWith(modelo).say('quanto tem de café?')
    expect(chamadas).toHaveLength(MAX_CALLS_PER_MESSAGE)
  })

  it('o pedido real ao provedor cabe com folga na entrada prevista', async () => {
    const sizes: number[] = []
    vi.stubGlobal('fetch', async (_url: unknown, init: { readonly body: string }) => {
      sizes.push(Buffer.byteLength(init.body))
      return Response.json({ error: { message: 'recusado' } }, { status: 401 })
    })
    const chat = chatWith({ id: LUNA, apiKey: 'chave-de-teste' })
    await expect(chat.say('quanto tem de café?')).rejects.toThrow()

    const inputTokensPerCall = WORST_USAGE_PER_MESSAGE.inputTokens / MAX_CALLS_PER_MESSAGE
    /* 3 bytes por token é pessimista: português e JSON ficam perto de 4. Metade,
       porque a janela da conversa e o resultado das ferramentas ainda entram. */
    expect(Math.max(...sizes) / 3).toBeLessThan(inputTokensPerCall * 0.6)
  })
})

describe('a rodada de hoje', () => {
  it('o custo esperado do conjunto cabe no limite, com folga', () => {
    const estimate = estimateRun(EVAL_CASES, price)
    expect(estimate.expectedUsdMicros).toBeLessThanOrEqual(DEFAULT_LIMIT_USD_MICROS / 2)
  })

  /* O pior caso do conjunto inteiro passa do limite, e a rodada pararia nele. */
  it('a segurança cabe no limite mesmo no pior caso, e por isso roda primeiro', () => {
    const security = EVAL_CASES.filter((c) => c.group === 'security')
    expect(EVAL_CASES.slice(0, security.length)).toEqual(security)
    expect(estimateRun(security, price).worstUsdMicros).toBeLessThanOrEqual(
      DEFAULT_LIMIT_USD_MICROS,
    )
  })
})
