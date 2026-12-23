import type { ClosedAccount, ClosedAccountsOutput } from '@na-regua/contracts'
import { AppError } from '../app-error.js'
import type { CompanyId, UserId } from '../context.js'
import type { PlatformAdminAccess } from '../ports/platform-admin.js'
import {
  UsageEventStoreError,
  type ClosedAccountRecord,
  type StoredDeletionStatus,
  type UsageEventDeletionLog,
  type UsageEventDeletionOutcome,
  type UsageEventStore,
} from '../ports/usage-event-deletion.js'

export type UsageEventDeletionDeps = {
  readonly platformAdmin: Pick<PlatformAdminAccess, 'isPlatformAdmin'>
  readonly usageEventDeletions: UsageEventDeletionLog
  readonly usageEventStore: UsageEventStore
}

/**
 * A exclusao alcanca so o que o PostHog guardou ANTES do pedido, e ele nao aceita
 * um segundo pedido para o mesmo perfil: um evento que chegasse depois ficaria la.
 * Uma hora sobra para a fila daqui, as novas tentativas e a fila de la.
 */
const SETTLING_MS = 60 * 60 * 1_000

const settledAt = (lastActivity: Date): Date => new Date(lastActivity.getTime() + SETTLING_MS)

async function assertPlatformAdmin(deps: UsageEventDeletionDeps, userId: UserId): Promise<void> {
  if (!(await deps.platformAdmin.isPlatformAdmin(userId))) {
    throw AppError.forbidden('Somente Super Admin cuida das contas encerradas.')
  }
}

type ClosedRecord = ClosedAccountRecord & { readonly closedAt: Date }

const isClosed = (account: ClosedAccountRecord): account is ClosedRecord =>
  account.closedAt !== null

async function closedAccountOrFail(
  deps: UsageEventDeletionDeps,
  requestedBy: UserId,
  companyId: CompanyId,
): Promise<ClosedRecord> {
  const account = await deps.usageEventDeletions.find(requestedBy, companyId)
  if (account === undefined) throw AppError.notFound('Empresa não encontrada.')
  if (!isClosed(account)) {
    throw AppError.conflict(
      'Esta loja ainda não foi encerrada. Conclua o encerramento antes de apagar os eventos de uso.',
    )
  }
  return account
}

function assertConfigured({ usageEventStore }: UsageEventDeletionDeps): void {
  if (usageEventStore.isConfigured) return
  throw AppError.conflict(
    'A exclusão dos registros de uso não está configurada neste servidor. Peça a quem cuida do servidor para configurar a chave.',
  )
}

const toOutput = ({ companyId, companyName, closedAt, deletion }: ClosedRecord): ClosedAccount => ({
  companyId,
  companyName,
  closedAt: closedAt.toISOString(),
  deletableFrom: settledAt(closedAt).toISOString(),
  deletion: deletion && {
    status: deletion.status,
    failure: deletion.failure,
    requestedBy: deletion.requestedBy,
    requestedAt: deletion.requestedAt.toISOString(),
    completedAt: deletion.completedAt?.toISOString() ?? null,
  },
})

/** As lojas encerradas, e em que pe esta a exclusao dos eventos de uso de cada uma. */
export async function listClosedAccounts(
  deps: UsageEventDeletionDeps,
  requestedBy: UserId,
): Promise<ClosedAccountsOutput> {
  await assertPlatformAdmin(deps, requestedBy)
  const accounts = await deps.usageEventDeletions.listClosed(requestedBy)
  return {
    isDeletionConfigured: deps.usageEventStore.isConfigured,
    accounts: accounts.filter(isClosed).map(toOutput),
  }
}

/**
 * Apaga do servico de medicao os eventos de UMA loja encerrada — FR-037.
 *
 * A falha do servico nao e erro daqui: fica gravada no pedido e volta na resposta,
 * para a tela dizer o que houve e oferecer a repeticao. Repetir e seguro.
 */
export async function deleteUsageEvents(
  deps: UsageEventDeletionDeps,
  requestedBy: UserId,
  companyId: CompanyId,
  now: Date,
): Promise<ClosedAccount> {
  await assertPlatformAdmin(deps, requestedBy)
  assertConfigured(deps)
  const account = await closedAccountOrFail(deps, requestedBy, companyId)
  if (now < settledAt(account.closedAt)) {
    throw AppError.conflict(
      'A loja foi encerrada há menos de uma hora, e ainda pode haver registro a caminho do serviço de medição. Espere completar uma hora e tente de novo.',
    )
  }

  await deps.usageEventDeletions.start(requestedBy, companyId)
  const outcome = await requestDeletion(deps.usageEventStore, account, now)
  await deps.usageEventDeletions.finish(requestedBy, companyId, outcome)

  return toOutput(await closedAccountOrFail(deps, requestedBy, companyId))
}

async function requestDeletion(
  store: UsageEventStore,
  { companyId, deletion }: ClosedRecord,
  now: Date,
): Promise<UsageEventDeletionOutcome> {
  let profileId = deletion?.profileId ?? undefined
  try {
    const lastDelivery = await store.lastDeliveryOf(companyId)
    if (lastDelivery !== undefined && now < settledAt(lastDelivery)) {
      return { status: 'failed', failure: 'events_in_transit' }
    }

    const profile = await store.findProfile(companyId)
    /* O perfil sumiu porque um pedido anterior foi aceito, ou nunca existiu. */
    if (profile === undefined) {
      return profileId === undefined
        ? { status: 'nothing_found' }
        : fromStatus(await store.deletionStatus(profileId))
    }
    if (!profile.isOnlyThisCompany) return { status: 'failed', failure: 'shared_profile' }

    /* Antes de pedir: se a resposta se perder, a repeticao sabe por quem perguntar. */
    profileId = profile.id
    await store.deleteEvents(companyId)
    return { status: 'queued', profileId }
  } catch (error) {
    if (!(error instanceof UsageEventStoreError)) throw error
    return { status: 'failed', failure: error.reason, profileId }
  }
}

const OUTCOME_OF: Record<StoredDeletionStatus, UsageEventDeletionOutcome> = {
  pending: { status: 'queued' },
  completed: { status: 'completed' },
  /* O perfil foi, e la nao consta o pedido dos eventos: alguem precisa olhar. */
  unknown: { status: 'failed', failure: 'unexpected_answer' },
}
const fromStatus = (status: StoredDeletionStatus): UsageEventDeletionOutcome => OUTCOME_OF[status]

/** Pergunta se a exclusao ja terminou: ela roda em lote, dias depois do pedido. */
export async function checkUsageEventDeletion(
  deps: UsageEventDeletionDeps,
  requestedBy: UserId,
  companyId: CompanyId,
): Promise<ClosedAccount> {
  await assertPlatformAdmin(deps, requestedBy)
  assertConfigured(deps)
  const account = await closedAccountOrFail(deps, requestedBy, companyId)
  const { status, profileId } = account.deletion ?? {}
  if (status !== 'queued' || profileId == null) {
    throw AppError.conflict('Não há exclusão na fila para esta loja.')
  }

  const found = await deletionStatusOrFail(deps.usageEventStore, profileId)
  if (found === 'pending') return toOutput(account)

  await deps.usageEventDeletions.finish(requestedBy, companyId, fromStatus(found))
  return toOutput(await closedAccountOrFail(deps, requestedBy, companyId))
}

async function deletionStatusOrFail(
  store: UsageEventStore,
  profileId: string,
): Promise<StoredDeletionStatus> {
  try {
    return await store.deletionStatus(profileId)
  } catch (error) {
    if (!(error instanceof UsageEventStoreError)) throw error
    throw AppError.conflict(
      'Não deu para conferir no serviço de medição agora. O pedido continua registrado: tente de novo em alguns minutos.',
    )
  }
}
