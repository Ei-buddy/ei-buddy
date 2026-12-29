import type { AiTurnRepository } from '@na-regua/core'
import type { Sql } from 'postgres'
import { withTenant } from './tenant.js'

/** Os turnos do Buddy no banco — NR-408. So insere e soma (FR-019, FR-020). */
export function createAiTurnRepository(sql: Sql, timeZone: string): AiTurnRepository {
  return {
    record: async (turn) => {
      await withTenant(
        sql,
        turn.companyId,
        (tx) => tx`
          INSERT INTO ai_turns (
            company_id, occurred_at, channel, model, steps,
            input_tokens, cached_input_tokens, output_tokens,
            cost_usd_micros, duration_ms, outcome, is_by_platform_admin
          ) VALUES (
            ${turn.companyId}, ${turn.occurredAt}, ${turn.channel}, ${turn.model}, ${turn.steps},
            ${turn.inputTokens}, ${turn.cachedInputTokens}, ${turn.outputTokens},
            ${turn.costUsdMicros}, ${turn.durationMs}, ${turn.outcome},
            /* Comparado como texto: um autor que nao e uuid (o do Studio) nao
               pode derrubar a gravacao do custo. */
            ${turn.channel !== 'whatsapp'} AND EXISTS (
              SELECT 1 FROM platform_admin_windows(${turn.companyId}) w
               WHERE w.user_id::text = ${turn.actorId}
                 AND ${turn.occurredAt}::timestamptz BETWEEN w.started_at AND w.ended_at
            )
          )
        `,
      )
    },

    /* `SUM` ignora nulo, entao o turno sem preco e contado a parte. As duas
       somas chegam como texto. O filtro por loja repete a RLS para o indice
       servir mesmo a um papel que a ignora. */
    monthlyUsage: async (companyId, at) => {
      const [row] = await withTenant(
        sql,
        companyId,
        (tx) => tx<{ cost_usd_micros: string; unpriced_turns: string }[]>`
          WITH month AS (
            SELECT date_trunc('month', ${at}::timestamptz AT TIME ZONE ${timeZone}) AS starts_at
          )
          SELECT COALESCE(SUM(t.cost_usd_micros), 0)                AS cost_usd_micros,
                 COUNT(*) FILTER (WHERE t.cost_usd_micros IS NULL)  AS unpriced_turns
          FROM ai_turns t
          WHERE t.company_id = ${companyId}
            AND t.occurred_at >= (SELECT starts_at AT TIME ZONE ${timeZone} FROM month)
            AND t.occurred_at <  (SELECT (starts_at + interval '1 month') AT TIME ZONE ${timeZone} FROM month)
        `,
      )
      return {
        costUsdMicros: Number(row?.cost_usd_micros ?? 0),
        unpricedTurns: Number(row?.unpriced_turns ?? 0),
      }
    },
  }
}
