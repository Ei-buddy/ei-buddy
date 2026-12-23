import type { ExecutionContext } from '../context.js'
import type { AiTurnRepository } from '../ports/ai-turns.js'

const USD_MICROS_PER_CENT = 10_000

export type CheckAiBudgetDeps = {
  readonly aiTurns: Pick<AiTurnRepository, 'monthlyUsage'>
  /** Centavos de DOLAR, a moeda da fatura e de `ai_turns`: nao ha cambio aqui. */
  readonly monthlyBudgetUsdCents: number
}

export type AiBudgetStatus = {
  readonly isExceeded: boolean
  /** Turnos do mes que o teto nao enxerga, porque o custo e desconhecido. */
  readonly unpricedTurns: number
}

/**
 * A loja ja gastou o teto de IA do mes? — FR-020, RNF-073.
 *
 * O turno e gravado sem ninguem esperar (`recordAiTurn`), entao a leitura pode
 * vir sem os que ainda estao em voo. Folga aceita: o gasto passa do teto em, no
 * maximo, esses turnos e o proprio que cruzou o limite, fracoes de centavo cada
 * um. Fechar a folga exigiria segurar a resposta da dona ate a gravacao.
 */
export async function checkAiBudget(
  deps: CheckAiBudgetDeps,
  ctx: ExecutionContext,
): Promise<AiBudgetStatus> {
  const usage = await deps.aiTurns.monthlyUsage(ctx.companyId, ctx.now)
  return {
    isExceeded: usage.costUsdMicros >= deps.monthlyBudgetUsdCents * USD_MICROS_PER_CENT,
    unpricedTurns: usage.unpricedTurns,
  }
}
