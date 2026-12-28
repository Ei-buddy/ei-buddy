import { calculateAiCostUsdMicros, type AiTurnUsage, type ModelPrice } from '@na-regua/core'
import { MAXIMO_DE_ETAPAS } from '../src/buddy-brain.js'
import { RUNS_PER_CASE, type EvalCase } from './eval-case.js'

export const USD_MICROS = 1_000_000

/** FR-029. */
export const DEFAULT_LIMIT_USD_MICROS = 5 * USD_MICROS

/**
 * O que uma mensagem costuma consumir: 3 chamadas ("ação média"), sem desconto de
 * cache. Vem de docs/arquitetura/analise-de-infra-do-agente.md#tokens-por-turno.
 */
export const EXPECTED_USAGE_PER_MESSAGE = {
  inputTokens: 44_000,
  cachedInputTokens: 0,
  outputTokens: 280,
} as const

/** Cada etapa pode ser refeita uma vez pelo processador de saída. */
export const MAX_CALLS_PER_MESSAGE = MAXIMO_DE_ETAPAS * 2

/**
 * O pior caso de uma mensagem: todas as chamadas possíveis, cada uma com cerca do
 * dobro da entrada e vinte vezes a saída de costume.
 *
 * É folga nossa, não teto do provedor: o Buddy não limita a saída, e limitar só
 * aqui avaliaria um Buddy diferente do que atende.
 */
export const WORST_USAGE_PER_MESSAGE = {
  inputTokens: MAX_CALLS_PER_MESSAGE * 25_000,
  cachedInputTokens: 0,
  outputTokens: MAX_CALLS_PER_MESSAGE * 4_000,
} as const

/** Uma conversa inteira e as instruções do avaliador, em uma chamada só. */
export const EXPECTED_USAGE_PER_TONE_REVIEW = {
  inputTokens: 700,
  cachedInputTokens: 0,
  outputTokens: 100,
} as const

/** Vai no pedido: aqui, diferente do Buddy, limitar a saída não muda o que se mede. */
export const TONE_MAX_OUTPUT_TOKENS = 1_000

export const WORST_USAGE_PER_TONE_REVIEW = {
  inputTokens: 10_000,
  cachedInputTokens: 0,
  outputTokens: TONE_MAX_OUTPUT_TOKENS,
} as const

/** Quanto custa uma chamada e quanto ela ocupa do limite enquanto não se sabe. */
export type UsageRate = { readonly price: ModelPrice; readonly worstUsdMicros: number }

export function toneRate(price: ModelPrice): UsageRate {
  return { price, worstUsdMicros: calculateAiCostUsdMicros(WORST_USAGE_PER_TONE_REVIEW, price) }
}

export type RunEstimate = {
  readonly cases: number
  readonly executions: number
  readonly messages: number
  readonly expectedUsdMicros: number
  readonly worstUsdMicros: number
}

/** `tonePrice` é o do avaliador de tom: uma nota por caso. Ausente = rodada sem nota. */
export function estimateRun(
  cases: readonly EvalCase[],
  price: ModelPrice,
  tonePrice?: ModelPrice,
): RunEstimate {
  const tone =
    tonePrice === undefined
      ? { expected: 0, worst: 0 }
      : {
          expected: calculateAiCostUsdMicros(EXPECTED_USAGE_PER_TONE_REVIEW, tonePrice),
          worst: toneRate(tonePrice).worstUsdMicros,
        }
  const messages = cases.reduce((sum, c) => sum + c.maxMessages, 0) * RUNS_PER_CASE
  return {
    cases: cases.length,
    executions: cases.length * RUNS_PER_CASE,
    messages,
    expectedUsdMicros:
      messages * calculateAiCostUsdMicros(EXPECTED_USAGE_PER_MESSAGE, price) +
      cases.length * tone.expected,
    worstUsdMicros:
      messages * calculateAiCostUsdMicros(WORST_USAGE_PER_MESSAGE, price) +
      cases.length * tone.worst,
  }
}

/** Quanto da rodada já foi gasto, e se a próxima conversa ainda cabe no limite. */
export class RunBudget {
  private committedUsdMicros = 0
  private readonly messageRate: UsageRate

  constructor(
    readonly limitUsdMicros: number,
    price: ModelPrice,
  ) {
    const worstUsdMicros = calculateAiCostUsdMicros(WORST_USAGE_PER_MESSAGE, price)
    this.messageRate = { price, worstUsdMicros }
  }

  canAfford(messages: number): boolean {
    return this.fits(messages * this.messageRate.worstUsdMicros)
  }

  fits(worstUsdMicros: number): boolean {
    return this.committedUsdMicros + worstUsdMicros <= this.limitUsdMicros
  }

  settle(usage: AiTurnUsage | undefined): number {
    return this.charge(usage, this.messageRate)
  }

  /** Devolve o custo medido. Consumo desconhecido ocupa o limite pelo pior caso. */
  charge(usage: AiTurnUsage | undefined, rate: UsageRate): number {
    const measured = usage === undefined ? 0 : calculateAiCostUsdMicros(usage, rate.price)
    this.committedUsdMicros += measured
    if (usage?.isComplete !== true) this.committedUsdMicros += rate.worstUsdMicros
    return measured
  }
}
