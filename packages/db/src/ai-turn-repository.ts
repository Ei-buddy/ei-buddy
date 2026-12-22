import type { AiTurnRepository } from '@na-regua/core'
import type { Sql } from 'postgres'
import { withTenant } from './tenant.js'

/** Os turnos do Buddy no banco — NR-308. So insere (FR-019). */
export function createAiTurnRepository(sql: Sql): AiTurnRepository {
  return {
    record: async (turn) => {
      await withTenant(
        sql,
        turn.companyId,
        (tx) => tx`
          INSERT INTO ai_turns (
            company_id, occurred_at, channel, model, steps,
            input_tokens, cached_input_tokens, output_tokens,
            cost_usd_micros, duration_ms, outcome
          ) VALUES (
            ${turn.companyId}, ${turn.occurredAt}, ${turn.channel}, ${turn.model}, ${turn.steps},
            ${turn.inputTokens}, ${turn.cachedInputTokens}, ${turn.outputTokens},
            ${turn.costUsdMicros}, ${turn.durationMs}, ${turn.outcome}
          )
        `,
      )
    },
  }
}
