import type { PendingReplyStore } from '@na-regua/core'
import type { Sql } from 'postgres'
import { parseConversationKey } from './conversation-identity.js'
import { withTenant } from './tenant.js'

const PROVIDER = 'meta'

type Row = {
  readonly message_ids: string[]
  readonly confirmation_id: string | null
  readonly sent_parts: number
  readonly text: string
  readonly turn_at: Date
  readonly is_superseded: boolean
  readonly was_proposal_shown: boolean
}

/**
 * Onde esta a resposta que falta entregar — NR-442.
 *
 * Fica no aviso que a Meta vai reentregar (`webhook_events`), como o id da linha em
 * `messages`. Sem texto e sem telefone, como a spec 009 pede para essa tabela.
 */
export function createPendingReplyStore(sql: Sql): PendingReplyStore {
  return {
    save: async (companyId, reply) => {
      const identity = parseConversationKey(reply.conversationKey)
      if (identity === undefined) return
      await withTenant(sql, companyId, async (tx) => {
        const [text] = await tx<{ id: string }[]>`
          SELECT m.id
            FROM messages m
            JOIN conversations c ON c.id = m.conversation_id
           WHERE m.company_id = ${companyId}
             AND c.channel = ${identity.channel}
             AND c.number_from = ${identity.numberFrom}
             AND m.role = 'assistant'
             AND m.created_at = ${reply.turnAt}
             AND m.deleted_at IS NULL
           LIMIT 1
        `
        if (text === undefined) return
        const reference = {
          reply: {
            textId: text.id,
            messageIds: [...reply.messageIds],
            sentParts: reply.sentParts,
            confirmationId: reply.confirmationId ?? null,
          },
        }
        await tx`
          UPDATE webhook_events
             SET payload = payload || ${tx.json(reference)}
           WHERE provider = ${PROVIDER}
             AND company_id = ${companyId}
             AND event_id = ANY(${[...reply.messageIds]})
             AND processed_at IS NULL
        `
      })
    },

    find: (companyId, messageId) =>
      withTenant(sql, companyId, async (tx) => {
        const [row] = await tx<Row[]>`
          SELECT ARRAY(SELECT jsonb_array_elements_text(e.payload #> '{reply,messageIds}'))
                   AS message_ids,
                 e.payload #>> '{reply,confirmationId}' AS confirmation_id,
                 (e.payload #>> '{reply,sentParts}')::int AS sent_parts,
                 m.body AS text,
                 m.created_at AS turn_at,
                 EXISTS (
                   SELECT 1 FROM messages later
                    WHERE later.conversation_id = m.conversation_id
                      AND later.created_at > m.created_at
                      AND later.deleted_at IS NULL
                 ) AS is_superseded,
                 EXISTS (
                   SELECT 1 FROM confirmations c
                    WHERE c.id = (e.payload #>> '{reply,confirmationId}')::uuid
                      AND c.company_id = ${companyId}
                      AND c.payload->>'deliveredAt' IS NOT NULL
                 ) AS was_proposal_shown
            FROM webhook_events e
            JOIN messages m ON m.id = (e.payload #>> '{reply,textId}')::uuid
           WHERE e.provider = ${PROVIDER}
             AND e.company_id = ${companyId}
             AND e.event_id = ${messageId}
             AND m.company_id = ${companyId}
             AND m.deleted_at IS NULL
        `
        if (row === undefined) return undefined
        return {
          messageIds: row.message_ids,
          turnAt: row.turn_at,
          confirmationId: row.confirmation_id ?? undefined,
          sentParts: row.sent_parts,
          text: row.text,
          isSuperseded: row.is_superseded,
          wasProposalShown: row.was_proposal_shown,
        }
      }),
  }
}
