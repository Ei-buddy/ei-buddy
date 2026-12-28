import type {
  AuditQueryInput,
  PlatformAuditActorsOutput,
  PlatformAuditLogOutput,
} from '@na-regua/contracts'
import { AppError } from '../app-error.js'
import type { UserId } from '../context.js'
import type { PlatformAuditQueries } from '../ports/audit-trail.js'
import type { PlatformAdminAccess } from '../ports/platform-admin.js'
import { withActorName } from '../system-actor.js'

/**
 * A auditoria da plataforma — NR-251, DEC-033.
 *
 * A trilha da loja (`listAuditTrail`) continua sendo do dono, e o Super Admin
 * continua podendo le-la entrando na loja. Esta e a outra porta, pedida em
 * 01/12: o Super Admin ve, na Plataforma, quem agiu em TODAS as lojas, em que
 * loja e o que fez — sem entrar em nenhuma.
 *
 * Quem pode e conferido aqui E no banco: aqui para a resposta ser um 403
 * claro; la para que nenhum caminho novo atravesse lojas sem a checagem.
 */

export type PlatformAuditDeps = {
  readonly access: Pick<PlatformAdminAccess, 'isPlatformAdmin'>
  readonly queries: PlatformAuditQueries
}

const MSG_NAO_E_ADMIN = 'Somente Super Admin vê a auditoria da plataforma.'

async function exigirSuperAdmin(deps: PlatformAuditDeps, userId: UserId): Promise<void> {
  if (!(await deps.access.isPlatformAdmin(userId))) throw AppError.forbidden(MSG_NAO_E_ADMIN)
}

/** Quem agiu na plataforma inteira — a tela abre por aqui, como a da loja. */
export async function listPlatformAuditActors(
  deps: PlatformAuditDeps,
  requestedBy: UserId,
): Promise<PlatformAuditActorsOutput> {
  await exigirSuperAdmin(deps, requestedBy)
  return { actors: (await deps.queries.listActors(requestedBy)).map(withActorName) }
}

/** A trilha de todas as lojas, com os filtros da trilha da loja. */
export async function listPlatformAuditTrail(
  deps: PlatformAuditDeps,
  requestedBy: UserId,
  input: AuditQueryInput,
): Promise<PlatformAuditLogOutput> {
  await exigirSuperAdmin(deps, requestedBy)

  const { entries, total } = await deps.queries.list(requestedBy, input)

  return {
    entries: entries.map(withActorName),
    total,
    page: input.page,
    pageSize: input.pageSize,
  }
}
