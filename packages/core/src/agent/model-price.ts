import type { AiTurnUsage } from '../ports/ai-turns.js'

/**
 * Preco dos modelos de IA — FR-018, FR-019.
 *
 * Sem banco, para o registro do turno e os evals usarem a mesma tabela.
 *
 * Os valores sao inteiros em milionesimos de dolar por MILHAO de tokens: US$
 * 0,10 e `100_000`. Um centavo de dolar seria grosso demais, e um decimal
 * acumularia erro.
 */
export type ModelPrice = {
  /** Com o provedor, porque o mesmo modelo custa diferente em outro lugar. */
  readonly model: string
  readonly effectiveFrom: Date
  readonly inputUsdMicrosPerMillion: number
  readonly cachedInputUsdMicrosPerMillion: number
  readonly outputUsdMicrosPerMillion: number
}

/**
 * Mudou o preco? ACRESCENTE uma linha com o novo inicio de vigencia; nao edite a
 * antiga. A vigencia inicial e a data da consulta a tabela oficial, em
 * docs/arquitetura/analise-de-infra-do-agente.md#fatura-do-modelo.
 */
export const MODEL_PRICES: readonly ModelPrice[] = [
  {
    model: 'openai/gpt-6-luna',
    effectiveFrom: new Date('2026-11-16T00:00:00.000Z'),
    inputUsdMicrosPerMillion: 100_000,
    cachedInputUsdMicrosPerMillion: 10_000,
    outputUsdMicrosPerMillion: 500_000,
  },
  {
    model: 'openai/gpt-5.4-mini',
    effectiveFrom: new Date('2026-11-16T00:00:00.000Z'),
    inputUsdMicrosPerMillion: 750_000,
    cachedInputUsdMicrosPerMillion: 75_000,
    outputUsdMicrosPerMillion: 4_500_000,
  },
]

const TOKENS_PER_PRICE_UNIT = 1_000_000n

/** O preco em vigor naquele momento, ou `undefined` se nao ha nenhum. */
export function findModelPrice(
  model: string,
  at: Date,
  prices: readonly ModelPrice[] = MODEL_PRICES,
): ModelPrice | undefined {
  return prices
    .filter((p) => p.model === model && p.effectiveFrom.getTime() <= at.getTime())
    .sort((a, b) => b.effectiveFrom.getTime() - a.effectiveFrom.getTime())[0]
}

/**
 * O custo em milionesimos de dolar, inteiro.
 *
 * Soma tudo antes de dividir: arredonda uma vez por turno, e nao uma por
 * parcela. `BigInt` porque a soma cresce como tokens vezes preco.
 */
export function calculateAiCostUsdMicros(
  usage: Pick<AiTurnUsage, 'inputTokens' | 'cachedInputTokens' | 'outputTokens'>,
  price: ModelPrice,
): number {
  const uncachedInputTokens = usage.inputTokens - usage.cachedInputTokens
  const total =
    BigInt(uncachedInputTokens) * BigInt(price.inputUsdMicrosPerMillion) +
    BigInt(usage.cachedInputTokens) * BigInt(price.cachedInputUsdMicrosPerMillion) +
    BigInt(usage.outputTokens) * BigInt(price.outputUsdMicrosPerMillion)

  return Number((total + TOKENS_PER_PRICE_UNIT / 2n) / TOKENS_PER_PRICE_UNIT)
}
