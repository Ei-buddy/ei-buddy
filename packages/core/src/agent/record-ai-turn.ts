import type { ExecutionContext } from '../context.js'
import type { AiTurnOutcome, AiTurnRepository, AiTurnUsage } from '../ports/ai-turns.js'
import { calculateAiCostUsdMicros, findModelPrice, type ModelPrice } from './model-price.js'

export type RecordAiTurnDeps = {
  readonly aiTurns: AiTurnRepository
  /** Ausente = a tabela oficial, `MODEL_PRICES`. */
  readonly prices?: readonly ModelPrice[]
}

export type RecordAiTurnInput = {
  readonly usage: AiTurnUsage
  readonly outcome: AiTurnOutcome
  readonly durationMs: number
}

/**
 * Grava o consumo de um turno do Buddy, com o preco em vigor — FR-017 a FR-019.
 *
 * Sem `assertCanWrite`: a loja restrita ainda consulta pelo Buddy, e essa
 * consulta custa. Quem grava aqui e o sistema, nao a dona.
 */
export async function recordAiTurn(
  deps: RecordAiTurnDeps,
  ctx: ExecutionContext,
  input: RecordAiTurnInput,
): Promise<void> {
  const { isComplete, ...usage } = input.usage
  const price = findModelPrice(usage.model, ctx.now, deps.prices)

  await deps.aiTurns.record({
    ...usage,
    companyId: ctx.companyId,
    channel: ctx.channel,
    costUsdMicros:
      price === undefined || !isComplete ? null : calculateAiCostUsdMicros(usage, price),
    durationMs: Math.round(input.durationMs),
    outcome: input.outcome,
    occurredAt: ctx.now,
  })
}
