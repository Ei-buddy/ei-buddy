import type { UsageEventNameFrom, UsageEventRecord } from '@na-regua/contracts'
import type { CompanyId, UserId } from '../context.js'

/**
 * Para onde vao os eventos de uso — spec 014, FR-026.
 *
 * `core` nao sabe que e o PostHog. Desligado e o normal: sem chave, ou com o
 * interruptor geral apagado, quem monta entrega `noopUsageEventSink`.
 */
export interface UsageEventSink {
  readonly isOn: boolean
  /** Nunca lanca e nunca espera a rede: a resposta nao depende disto (FR-007). */
  send(event: UsageEventRecord): void
}

export const noopUsageEventSink: UsageEventSink = { isOn: false, send: () => {} }

/** De quem e o uso. `userId` nulo = o servidor agiu sem pessoa. */
export type UsageSubject = {
  readonly companyId: CompanyId
  readonly userId: UserId | null
}

export type UsageMeasurement = {
  /**
   * Se o uso desta pessoa nesta loja pode ser medido agora. Falso para a loja que
   * pediu para nao ser medida, para a que encerrou a conta e para o Super Admin
   * dentro da loja, que nao e uso dela.
   */
  isMeasured(subject: UsageSubject, at: Date): Promise<boolean>
}

/** Quem fez, e quando. O `ExecutionContext` ja serve. */
export type UsageMoment = UsageSubject & {
  readonly now: Date
  /**
   * Quando a pessoa pediu, se o desfecho so veio depois, por um job. E por esta
   * hora que se sabe se quem pediu era o Super Admin dentro da loja.
   */
  readonly requestedAt?: Date | undefined
}

/**
 * O que o servidor sabe, contado pelo caso de uso que fez a operacao — FR-030.
 *
 * Chamado DEPOIS de gravar, e uma vez por operacao: reenvio e nova tentativa nao
 * contam de novo, e quem sabe distinguir e o proprio caso de uso.
 */
export interface UsageRecorder {
  /** Nunca lanca, e nao ha o que esperar. */
  record(moment: UsageMoment, name: UsageEventNameFrom<'server'>): void
}

/** `not_found` quando a loja nao existe. */
export type UsageMeasurementChange = 'changed' | 'unchanged' | 'not_found'

/**
 * O interruptor por loja, para o Super Admin que atende o pedido no Suporte —
 * FR-032. Recebe quem pede porque o banco confere de novo.
 */
export type UsageMeasurementSwitch = {
  /** `undefined` quando a loja nao existe. */
  read(requestedBy: UserId, companyId: CompanyId): Promise<boolean | undefined>
  /** A mudanca entra na trilha de auditoria da loja, na mesma transacao. */
  set(
    requestedBy: UserId,
    companyId: CompanyId,
    isMeasured: boolean,
  ): Promise<UsageMeasurementChange>
}
