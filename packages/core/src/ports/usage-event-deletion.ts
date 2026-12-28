import type { UsageEventDeletionFailure, UsageEventDeletionStatus } from '@na-regua/contracts'
import type { CompanyId, UserId } from '../context.js'

/** O que o servico de medicao guarda de uma loja. */
export type StoredUsageProfile = {
  readonly id: string
  /** Falso = o perfil responde por mais alguem, e apaga-lo levaria os eventos dele. */
  readonly isOnlyThisCompany: boolean
}

/** `unknown` = la nao consta pedido nenhum para este perfil. */
export type StoredDeletionStatus = 'pending' | 'completed' | 'unknown'

/**
 * Onde os eventos de uso ficam guardados, para apagar os de UMA loja — FR-037.
 *
 * `core` nao sabe que e o PostHog. Toda chamada pode lancar
 * `UsageEventStoreError`, que diz o motivo sem citar chave nem resposta de la.
 */
export interface UsageEventStore {
  /** Falso = a api esta sem a chave que apaga. */
  readonly isConfigured: boolean
  /**
   * Esvazia a fila de envio e diz quando saiu dela o ultimo evento da loja.
   * `undefined` = nenhum desde que a api subiu.
   */
  lastDeliveryOf(companyId: CompanyId): Promise<Date | undefined>
  /** `undefined` = a loja nunca teve evento, ou o perfil ja foi apagado. */
  findProfile(companyId: CompanyId): Promise<StoredUsageProfile | undefined>
  /** Pede para apagar o perfil da loja COM os eventos. Repetir e seguro. */
  deleteEvents(companyId: CompanyId): Promise<void>
  deletionStatus(profileId: string): Promise<StoredDeletionStatus>
}

export class UsageEventStoreError extends Error {
  constructor(readonly reason: UsageEventDeletionFailure) {
    super(`o servico de medicao nao apagou os eventos: ${reason}`)
    this.name = 'UsageEventStoreError'
  }
}

export type ClosedAccountRecord = {
  readonly companyId: CompanyId
  readonly companyName: string
  /** Nulo = a loja ainda nao foi encerrada. */
  readonly closedAt: Date | null
  readonly deletion: {
    readonly status: UsageEventDeletionStatus
    readonly failure: UsageEventDeletionFailure | null
    readonly profileId: string | null
    readonly requestedBy: string
    readonly requestedAt: Date
    readonly completedAt: Date | null
  } | null
}

export type UsageEventDeletionOutcome = {
  readonly profileId?: string | undefined
} & (
  | { readonly status: 'queued' | 'completed' | 'nothing_found' }
  | { readonly status: 'failed'; readonly failure: UsageEventDeletionFailure }
)

/**
 * O pedido e como ele terminou. `start` e `finish` gravam tambem na trilha da
 * loja, na mesma transacao. Recebe quem pede porque o banco confere de novo.
 */
export type UsageEventDeletionLog = {
  listClosed(requestedBy: UserId): Promise<readonly ClosedAccountRecord[]>
  /** A loja pedida, encerrada ou nao; `undefined` quando nao existe. */
  find(requestedBy: UserId, companyId: CompanyId): Promise<ClosedAccountRecord | undefined>
  start(requestedBy: UserId, companyId: CompanyId): Promise<void>
  finish(
    requestedBy: UserId,
    companyId: CompanyId,
    outcome: UsageEventDeletionOutcome,
  ): Promise<void>
}
