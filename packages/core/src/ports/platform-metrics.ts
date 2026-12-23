import type { MetricStores, SubscriptionStatus } from '@na-regua/contracts'
import type { CompanyId, UserId } from '../context.js'
import type { AiTurnOutcome } from './ai-turns.js'

/**
 * Os fatos de que as metricas do produto saem — FR-022, FR-023.
 *
 * O banco devolve FATOS, e quem decide o que conta e `core`. A unica soma feita
 * la e por dia (vendas) e por desfecho (turnos), porque trazer cada venda de
 * cada loja cresceria sem fim. Tudo que muda a conta (situacao da venda, canal,
 * sessao de Super Admin) vem separado nos grupos, sem filtro.
 *
 * Nenhum documento, telefone, nome de pessoa ou valor de venda passa por aqui.
 */
export type SaleFacts = {
  /** Dia de calendario no fuso da loja, `AAAA-MM-DD`. */
  readonly day: string
  readonly channel: 'app' | 'whatsapp' | 'api' | 'job'
  readonly status: 'open' | 'settled' | 'cancelled' | 'returned'
  /** Registrada em sessao de Super Admin dentro da loja. */
  readonly isByPlatformAdmin: boolean
  /** Com data anterior a criacao da conta: historico trazido de fora. */
  readonly isBeforeAccount: boolean
  readonly count: number
  readonly firstAt: Date
}

export type ProductFacts = {
  readonly isByPlatformAdmin: boolean
  readonly firstAt: Date
}

export type AiTurnFacts = {
  readonly outcome: AiTurnOutcome
  readonly isByPlatformAdmin: boolean
  readonly turns: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly durationMs: number
  /** Soma so dos turnos com preco. */
  readonly costUsdMicros: number
  readonly unpricedTurns: number
}

export type SubscriptionStatusChange = {
  readonly status: SubscriptionStatus
  readonly changedAt: Date
}

export type CompanyMetricFacts = {
  readonly companyId: CompanyId
  readonly companyName: string
  readonly isTest: boolean
  readonly isActive: boolean
  readonly deletedAt: Date | null
  readonly createdAt: Date
  readonly dataCompletedAt: Date | null
  /** Nulo = loja sem assinatura. */
  readonly subscription: {
    readonly planCode: string
    readonly status: SubscriptionStatus
    /** Do mais antigo para o mais novo. O primeiro e a criacao. */
    readonly statusChanges: readonly SubscriptionStatusChange[]
  } | null
  /** Desde a criacao da loja: M1 e o funil olham para tras de qualquer periodo. */
  readonly sales: readonly SaleFacts[]
  readonly products: readonly ProductFacts[]
  /** So do periodo pedido. */
  readonly aiTurns: readonly AiTurnFacts[]
}

/** Dias de calendario no fuso `timeZone`, os dois inclusive. Recorta so os turnos de IA. */
export type MetricPeriod = {
  readonly from: string
  readonly to: string
  readonly timeZone: string
}

/** `not_found` quando a loja nao existe. */
export type TestMarkResult = 'changed' | 'unchanged' | 'not_found'

/**
 * As leituras e a marca de loja de teste, para o Super Admin.
 *
 * Recebe quem pede porque o banco confere de novo e registra a leitura na mesma
 * chamada: nao ha caminho que leia entre lojas sem deixar rastro (RF-131).
 */
export type PlatformMetrics = {
  readFacts(
    requestedBy: UserId,
    query: MetricPeriod & { readonly stores: MetricStores },
  ): Promise<readonly CompanyMetricFacts[]>

  /** A mudanca entra na trilha de auditoria da loja, na mesma transacao. */
  markTestCompany(
    requestedBy: UserId,
    companyId: CompanyId,
    isTest: boolean,
  ): Promise<TestMarkResult>
}

/**
 * Os mesmos fatos, uma loja por vez e no contexto dela — para a rotina do
 * sistema (NR-406), que nao tem Super Admin por tras. A RLS vale normalmente.
 */
export type CompanyMetrics = {
  factsOf(companyId: CompanyId, period: MetricPeriod): Promise<CompanyMetricFacts | undefined>
}
