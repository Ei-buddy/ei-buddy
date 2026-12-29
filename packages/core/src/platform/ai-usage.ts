import type { AiUsage } from '@na-regua/contracts'
import type { AiTurnFacts } from '../ports/platform-metrics.js'

const RATE_SCALE = 1_000_000n

const sumOf = (turns: readonly AiTurnFacts[], field: keyof AiTurnFacts & NumericField): number =>
  turns.reduce((total, t) => total + t[field], 0)

type NumericField =
  'turns' | 'inputTokens' | 'outputTokens' | 'durationMs' | 'costUsdMicros' | 'unpricedTurns'

/**
 * O consumo de um conjunto de turnos.
 *
 * O custo e nulo quando ha turnos e nenhum tem preco: a soma daria zero, e zero
 * diria que foi de graca. Sem turno nenhum, zero e a verdade.
 */
export function summarizeAiUsage(facts: readonly AiTurnFacts[]): AiUsage {
  const turns = sumOf(facts, 'turns')
  const unpricedTurns = sumOf(facts, 'unpricedTurns')
  return {
    turns,
    inputTokens: sumOf(facts, 'inputTokens'),
    outputTokens: sumOf(facts, 'outputTokens'),
    averageDurationMs: turns === 0 ? null : Math.round(sumOf(facts, 'durationMs') / turns),
    costUsdMicros: turns > 0 && unpricedTurns === turns ? null : sumOf(facts, 'costUsdMicros'),
    unpricedTurns,
  }
}

/** Os turnos da loja, sem os de sessao de Super Admin. */
export const ownTurns = (facts: readonly AiTurnFacts[]): readonly AiTurnFacts[] =>
  facts.filter((t) => !t.isByPlatformAdmin)

export const platformAdminTurns = (facts: readonly AiTurnFacts[]): readonly AiTurnFacts[] =>
  facts.filter((t) => t.isByPlatformAdmin)

/** `BigInt` porque o produto dos dois milionesimos passa do inteiro seguro. */
export const usdToBrlMicros = (usdMicros: number, brlMicrosPerUsd: number): number =>
  Number((BigInt(usdMicros) * BigInt(brlMicrosPerUsd) + RATE_SCALE / 2n) / RATE_SCALE)
