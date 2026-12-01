import type { PlatformAuditLogEntry } from '@na-regua/contracts'
import type { PlatformAuditQueries } from '@na-regua/core'
import type { Sql } from 'postgres'

/**
 * A trilha de todas as lojas, para o Super Admin — NR-251, DEC-033.
 *
 * So chama as funcoes da migration 0056. Elas conferem `platform_admin_is` la
 * dentro e atravessam a RLS da trilha; daqui nao sai consulta direta a
 * `audit_logs`, que continua isolada por loja.
 */

type LinhaDaPessoa = {
  actor_id: string
  actor_name: string | null
  entries: string | number
  companies: string | number
  last_action_at: Date
}

type LinhaDaTrilha = {
  id: string
  company_id: string
  company_name: string | null
  entity: string
  entity_id: string
  action: string
  actor_id: string
  actor_name: string | null
  channel: string
  occurred_at: Date
  before: Record<string, unknown> | null
  after: Record<string, unknown> | null
  total_geral: string | number
}

const paraRegistro = (l: LinhaDaTrilha): PlatformAuditLogEntry => ({
  id: l.id,
  companyId: l.company_id,
  companyName: l.company_name,
  entity: l.entity,
  entityId: l.entity_id,
  action: l.action as PlatformAuditLogEntry['action'],
  actorId: l.actor_id,
  actorName: l.actor_name,
  channel: l.channel,
  occurredAt: l.occurred_at.toISOString(),
  before: l.before,
  after: l.after,
})

export function createPlatformAuditQueries(sql: Sql): PlatformAuditQueries {
  return {
    listActors: async (requestedBy) => {
      const linhas = await sql<LinhaDaPessoa[]>`
        SELECT * FROM platform_audit_actors(${requestedBy})
      `
      return linhas.map((l) => ({
        actorId: l.actor_id,
        actorName: l.actor_name,
        entries: Number(l.entries),
        companies: Number(l.companies),
        lastActionAt: l.last_action_at.toISOString(),
      }))
    },

    list: async (requestedBy, f) => {
      const linhas = await sql<LinhaDaTrilha[]>`
        SELECT * FROM platform_audit_list(
          ${requestedBy},
          ${f.actorId ?? null}::uuid,
          ${f.entity ?? null}::text,
          ${f.action ?? null}::text,
          ${f.from ?? null}::timestamptz,
          ${f.to ?? null}::timestamptz,
          ${f.pageSize},
          ${(f.page - 1) * f.pageSize}
        )
      `
      return { entries: linhas.map(paraRegistro), total: Number(linhas[0]?.total_geral ?? 0) }
    },
  }
}
