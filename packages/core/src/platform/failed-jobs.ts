import type {
  PlatformQueuesOutput,
  ResolveFailedJobsInput,
  ResolveFailedJobsOutput,
} from '@na-regua/contracts'
import { AppError } from '../app-error.js'
import type { UserId } from '../context.js'
import type { PlatformAdminAccess } from '../ports/platform-admin.js'
import type { PlatformQueues } from '../ports/platform-queues.js'

export type FailedJobsDeps = {
  readonly platformAdmin: Pick<PlatformAdminAccess, 'isPlatformAdmin' | 'listCompanies'>
  readonly queues: PlatformQueues
}

async function exigirSuperAdmin(deps: FailedJobsDeps, userId: UserId): Promise<void> {
  if (!(await deps.platformAdmin.isPlatformAdmin(userId))) {
    throw AppError.forbidden('Esta conta não tem acesso de Super Admin.')
  }
}

/**
 * As filas e o que falhou nelas, com o nome da loja — RNF-062.
 *
 * So Super Admin: atravessa todas as lojas, e o motivo da falha pode citar dado
 * de qualquer uma.
 */
export async function listFailedJobs(
  deps: FailedJobsDeps,
  requestedBy: UserId,
): Promise<PlatformQueuesOutput> {
  await exigirSuperAdmin(deps, requestedBy)
  const { queues, failed } = await deps.queues.overview()

  /* Sem falha de loja nenhuma, nao le a lista inteira de lojas a toa. */
  const nomes = failed.some((j) => j.companyId !== null)
    ? new Map(
        (await deps.platformAdmin.listCompanies(requestedBy)).map((c) => [
          c.id,
          c.tradeName ?? c.legalName,
        ]),
      )
    : new Map<string, string>()

  return {
    queues: [...queues],
    failed: failed.map((j) => ({
      ...j,
      companyName: j.companyId === null ? null : (nomes.get(j.companyId) ?? null),
    })),
  }
}

/**
 * Tenta de novo ou descarta. Repetir e seguro: cada consumidor confere o que ja
 * foi feito antes de fazer (a nota autorizada nao sai duas vezes — RNF-011).
 */
export async function resolveFailedJobs(
  deps: FailedJobsDeps,
  requestedBy: UserId,
  input: ResolveFailedJobsInput,
): Promise<ResolveFailedJobsOutput> {
  await exigirSuperAdmin(deps, requestedBy)
  const agir = input.action === 'retry' ? deps.queues.retry : deps.queues.discard

  let done = 0
  /* Um por vez: sao poucos, e um Redis lento nao recebe cem pedidos juntos. */
  for (const { queue, id } of input.jobs) if (await agir(queue, id)) done += 1
  return { done, missing: input.jobs.length - done }
}
