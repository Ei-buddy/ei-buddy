import type { PolicyNoticeViews } from '@na-regua/core'
import type { Sql } from 'postgres'

/** Quem viu o aviso de mudanca da politica — NR-415, migration 0069. */
export function createPolicyNoticeViews(sql: Sql): PolicyNoticeViews {
  return {
    hasSeen: async (userId, version) => {
      const [row] = await sql<{ was_seen: boolean }[]>`
        SELECT policy_notice_was_seen(${userId}::uuid, ${version}) AS was_seen
      `
      return row?.was_seen === true
    },

    record: async (userId, version) => {
      await sql`SELECT policy_notice_record_view(${userId}::uuid, ${version})`
    },
  }
}
