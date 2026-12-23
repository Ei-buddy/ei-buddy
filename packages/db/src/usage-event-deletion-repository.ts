import type { ClosedAccountRecord, UsageEventDeletionLog } from '@na-regua/core'
import type { Sql } from 'postgres'

type Deletion = NonNullable<ClosedAccountRecord['deletion']>

type AccountRow = {
  company_id: string
  company_name: string
  closed_at: Date | null
  /* Sem pedido nenhum, tudo daqui para baixo e nulo. */
  status: Deletion['status'] | null
  failure: Deletion['failure']
  stored_profile_id: string | null
  requested_by_name: string
  requested_at: Date
  completed_at: Date | null
}

const toRecord = (row: AccountRow): ClosedAccountRecord => ({
  companyId: row.company_id,
  companyName: row.company_name,
  closedAt: row.closed_at,
  deletion:
    row.status === null
      ? null
      : {
          status: row.status,
          failure: row.failure,
          profileId: row.stored_profile_id,
          requestedBy: row.requested_by_name,
          requestedAt: row.requested_at,
          completedAt: row.completed_at,
        },
})

/** O pedido para apagar os eventos de uso, e como terminou — NR-416, migration 0070. */
export function createUsageEventDeletionLog(sql: Sql): UsageEventDeletionLog {
  return {
    listClosed: async (requestedBy) => {
      const rows = await sql<AccountRow[]>`
        SELECT * FROM platform_closed_accounts(${requestedBy}, NULL)
      `
      return rows.map(toRecord)
    },

    find: async (requestedBy, companyId) => {
      const [row] = await sql<AccountRow[]>`
        SELECT * FROM platform_closed_accounts(${requestedBy}, ${companyId})
      `
      return row && toRecord(row)
    },

    start: async (requestedBy, companyId) => {
      await sql`SELECT platform_usage_event_deletion_start(${requestedBy}, ${companyId})`
    },

    finish: async (requestedBy, companyId, outcome) => {
      const failure = outcome.status === 'failed' ? outcome.failure : null
      await sql`
        SELECT platform_usage_event_deletion_finish(
          ${requestedBy}, ${companyId}, ${outcome.status}, ${failure}, ${outcome.profileId ?? null}
        )
      `
    },
  }
}
