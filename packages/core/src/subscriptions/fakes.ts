import type { SettledInvoice, Subscription, SubscriptionStatus } from '@na-regua/contracts'
import type { SubscriptionRepository } from '../ports/subscription-repository.js'

/**
 * Assinaturas em memoria — uma por empresa, como a `UNIQUE (company_id)`.
 *
 * A idempotencia do `startTrial` e reproduzida aqui de proposito: e uma
 * promessa da porta, e um falso permissivo deixaria passar o caso em que uma
 * retentativa de cadastro renova o teste de graca.
 */
export class InMemorySubscriptionRepository implements SubscriptionRepository {
  private readonly porEmpresa = new Map<string, Subscription>()
  private readonly vinculos = new Map<string, string>()

  async findByCompany(companyId: string): Promise<Subscription | undefined> {
    return this.porEmpresa.get(companyId)
  }

  async startTrial(entry: {
    companyId: string
    planCode: string
    trialEndsAt: Date
    createdAt: Date
  }): Promise<Subscription> {
    const existente = this.porEmpresa.get(entry.companyId)
    if (existente) return existente

    const nova: Subscription = {
      companyId: entry.companyId,
      planCode: entry.planCode,
      status: 'trial',
      trialEndsAt: entry.trialEndsAt.toISOString(),
      currentPeriodEndsAt: null,
      couponId: null,
      restrictedAt: null,
      cancelledAt: null,
      nextDueDate: null,
    }
    this.porEmpresa.set(entry.companyId, nova)
    return nova
  }

  async updateStatus(entry: {
    companyId: string
    status: SubscriptionStatus
    restrictedAt: Date | null
    cancelledAt: Date | null
    updatedAt: Date
  }): Promise<void> {
    const atual = this.porEmpresa.get(entry.companyId)
    if (!atual) return

    this.porEmpresa.set(entry.companyId, {
      ...atual,
      status: entry.status,
      restrictedAt: entry.restrictedAt === null ? null : entry.restrictedAt.toISOString(),
      cancelledAt: entry.cancelledAt === null ? null : entry.cancelledAt.toISOString(),
    })
  }

  async providerSubscriptionIdOf(companyId: string): Promise<string | null> {
    return this.vinculos.get(companyId) ?? null
  }

  async linkToProvider(entry: {
    companyId: string
    planCode: string
    providerSubscriptionId: string
    providerStatus: string
    nextDueDate: string
    couponId: string | null
    updatedAt: Date
  }): Promise<void> {
    const atual = this.porEmpresa.get(entry.companyId)
    if (!atual) return
    this.vinculos.set(entry.companyId, entry.providerSubscriptionId)
    this.porEmpresa.set(entry.companyId, {
      ...atual,
      planCode: entry.planCode,
      nextDueDate: entry.nextDueDate,
      couponId: entry.couponId,
      cancelledAt: null,
      currentPeriodEndsAt: null,
    })
  }

  async setCancellation(entry: {
    companyId: string
    status: SubscriptionStatus
    cancelledAt: Date | null
    endsAt: Date | null
    restrictedAt: Date | null
    updatedAt: Date
  }): Promise<void> {
    const atual = this.porEmpresa.get(entry.companyId)
    if (!atual) return
    this.porEmpresa.set(entry.companyId, {
      ...atual,
      status: entry.status,
      cancelledAt: entry.cancelledAt?.toISOString() ?? null,
      currentPeriodEndsAt: entry.endsAt?.toISOString() ?? null,
      restrictedAt: entry.restrictedAt?.toISOString() ?? null,
    })
  }

  async unlinkFromProvider(entry: {
    companyId: string
    forgetCoupon: boolean
    updatedAt: Date
  }): Promise<void> {
    const atual = this.porEmpresa.get(entry.companyId)
    if (!atual) return
    this.vinculos.delete(entry.companyId)
    this.porEmpresa.set(entry.companyId, {
      ...atual,
      nextDueDate: null,
      couponId: entry.forgetCoupon ? null : atual.couponId,
    })
  }

  async changePlan(entry: { companyId: string; planCode: string; updatedAt: Date }): Promise<void> {
    const atual = this.porEmpresa.get(entry.companyId)
    if (atual) this.porEmpresa.set(entry.companyId, { ...atual, planCode: entry.planCode })
  }

  async setNextDueDate(entry: {
    companyId: string
    nextDueDate: string
    updatedAt: Date
  }): Promise<void> {
    const atual = this.porEmpresa.get(entry.companyId)
    if (atual) this.porEmpresa.set(entry.companyId, { ...atual, nextDueDate: entry.nextDueDate })
  }

  /** Por empresa, as mensalidades gravadas, pelo id da fatura. */
  readonly pagas = new Map<string, Map<string, SettledInvoice>>()

  async recordSettledInvoices(entry: {
    companyId: string
    invoices: readonly SettledInvoice[]
  }): Promise<number> {
    const gravadas = this.pagas.get(entry.companyId) ?? new Map<string, SettledInvoice>()
    this.pagas.set(entry.companyId, gravadas)
    let novas = 0
    for (const fatura of entry.invoices) {
      if (gravadas.get(fatura.invoiceId)?.refunded === fatura.refunded) continue
      gravadas.set(fatura.invoiceId, fatura)
      novas += 1
    }
    return novas
  }

  /** Para o teste montar um estado sem passar pelo caminho feliz. */
  semear(assinatura: Subscription): void {
    this.porEmpresa.set(assinatura.companyId, assinatura)
  }
}
