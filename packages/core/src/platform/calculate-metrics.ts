import {
  planoPorCodigo,
  type MetricCount,
  type MetricId,
  type MetricNoDataReason,
  type MetricUnit,
  type PlatformMetric,
  type SubscriptionStatus,
} from '@na-regua/contracts'
import { somarDias } from '@na-regua/domain'
import { diaNoFuso } from '../dia-no-fuso.js'
import type { AiTurnFacts, CompanyMetricFacts } from '../ports/platform-metrics.js'
import { ownTurns, summarizeAiUsage, usdToBrlMicros } from './ai-usage.js'
import { completeWeeksOf, type MonthPeriod } from './metrics-period.js'
import { countSales, earliest, salesThatCount } from './usage-facts.js'

/**
 * M1 a M7 — FR-024. As definicoes sao as da spec 014, e o que ela deixa aberto
 * esta na frase de cada uma, que a tela mostra ao lado do numero.
 *
 * O dia em que a conta nasce e o 1o dia. As janelas sao dias de calendario no
 * fuso da loja, e nao multiplos de 24 horas.
 */

export type MetricsContext = {
  readonly period: MonthPeriod
  readonly timeZone: string
  /** Milionesimos de real por dolar. Ausente = sem cotacao, e a M7 fica sem dado. */
  readonly brlMicrosPerUsd?: number | undefined
}

type MetricSpec = {
  readonly id: MetricId
  readonly definition: string
  readonly unit: MetricUnit
  readonly numeratorUnit: MetricCount
  readonly denominatorUnit: MetricCount
}

const M1: MetricSpec = {
  id: 'M1',
  definition:
    'Lojas com ao menos uma venda entre o 24º e o 30º dia de conta, sobre as lojas que já completaram 30 dias.',
  unit: 'share',
  numeratorUnit: 'stores',
  denominatorUnit: 'stores',
}
const M2: MetricSpec = {
  id: 'M2',
  definition: 'Vendas registradas pelo WhatsApp, sobre todas as vendas do mês.',
  unit: 'share',
  numeratorUnit: 'sales',
  denominatorUnit: 'sales',
}
const M3: MetricSpec = {
  id: 'M3',
  definition:
    'Mediana do tempo entre a criação da conta e a primeira venda, entre as lojas que já venderam.',
  unit: 'seconds',
  numeratorUnit: 'stores',
  denominatorUnit: 'stores',
}
const M4: MetricSpec = {
  id: 'M4',
  definition:
    'Média de vendas por loja em cada semana em que ela vendeu. Só semanas fechadas, de segunda a domingo.',
  unit: 'sales_per_week',
  numeratorUnit: 'sales',
  denominatorUnit: 'store_weeks',
}
const M5: MetricSpec = {
  id: 'M5',
  definition:
    'Mensagens que o Buddy atendeu sem falha e sem correção da dona, sobre todas as mensagens do mês.',
  unit: 'share',
  numeratorUnit: 'turns',
  denominatorUnit: 'turns',
}
const M6: MetricSpec = {
  id: 'M6',
  definition:
    'Assinaturas pagas que foram canceladas ou bloqueadas no mês, sobre as que estavam ativas no início dele. Loja em período de teste não entra.',
  unit: 'share',
  numeratorUnit: 'subscriptions',
  denominatorUnit: 'subscriptions',
}
const M7: MetricSpec = {
  id: 'M7',
  definition:
    'Custo de IA do mês em reais, pela cotação configurada, sobre a mensalidade das lojas pagantes.',
  unit: 'share',
  numeratorUnit: 'brl_micros',
  denominatorUnit: 'brl_micros',
}

const measured = (
  spec: MetricSpec,
  numerator: number,
  denominator: number,
  value = numerator / denominator,
): PlatformMetric => ({ ...spec, status: 'ok', value, numerator, denominator })

const noData = (
  spec: MetricSpec,
  reason: MetricNoDataReason,
  numerator: number | null,
  denominator: number,
): PlatformMetric => ({ ...spec, status: 'no_data', reason, numerator, denominator })

const RETENTION_FIRST_DAY = 24
const RETENTION_LAST_DAY = 30

export function calculateMetrics(
  companies: readonly CompanyMetricFacts[],
  ctx: MetricsContext,
): readonly PlatformMetric[] {
  return [
    activeAfter30Days(companies, ctx),
    whatsappSalesShare(companies, ctx),
    timeToFirstSale(companies, ctx),
    weeklySalesPerActiveStore(companies, ctx),
    turnsWithoutCorrection(companies),
    monthlyChurn(companies, ctx),
    aiCostShare(companies, ctx),
  ]
}

/** Loja encerrada continua no denominador: tira-la contaria so quem sobreviveu. */
function activeAfter30Days(
  companies: readonly CompanyMetricFacts[],
  { period, timeZone }: MetricsContext,
): PlatformMetric {
  const cohort = companies
    .map((company) => ({ company, createdOn: diaNoFuso(company.createdAt, timeZone) }))
    .filter(({ createdOn }) => somarDias(createdOn, RETENTION_LAST_DAY) <= period.openDay)

  const retained = cohort.filter(({ company, createdOn }) => {
    const from = somarDias(createdOn, RETENTION_FIRST_DAY - 1)
    const to = somarDias(createdOn, RETENTION_LAST_DAY - 1)
    return salesThatCount(company).some((s) => s.day >= from && s.day <= to)
  })

  return cohort.length === 0
    ? noData(M1, 'no_store_old_enough', 0, 0)
    : measured(M1, retained.length, cohort.length)
}

function whatsappSalesShare(
  companies: readonly CompanyMetricFacts[],
  { period }: MetricsContext,
): PlatformMetric {
  const sales = companies
    .flatMap(salesThatCount)
    .filter((s) => s.day >= period.from && s.day <= period.to)
  const total = countSales(sales)
  return total === 0
    ? noData(M2, 'no_sales', 0, 0)
    : measured(M2, countSales(sales.filter((s) => s.channel === 'whatsapp')), total)
}

/** Loja que nunca vendeu fica fora da mediana, mas aparece no denominador da contagem. */
function timeToFirstSale(
  companies: readonly CompanyMetricFacts[],
  { period, timeZone }: MetricsContext,
): PlatformMetric {
  const existing = companies.filter((c) => diaNoFuso(c.createdAt, timeZone) <= period.to)
  const seconds = existing.flatMap((company) => {
    const firstSaleAt = earliest(salesThatCount(company).map((s) => s.firstAt))
    if (firstSaleAt === null || diaNoFuso(firstSaleAt, timeZone) > period.to) return []
    return [Math.round((firstSaleAt.getTime() - company.createdAt.getTime()) / 1_000)]
  })

  return seconds.length === 0
    ? noData(M3, 'no_first_sale', 0, existing.length)
    : measured(M3, seconds.length, existing.length, median(seconds))
}

function median(values: readonly number[]): number {
  const sorted = values.toSorted((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  const upper = sorted[middle] ?? 0
  return sorted.length % 2 === 1 ? upper : ((sorted[middle - 1] ?? upper) + upper) / 2
}

/**
 * Cada par loja e semana com venda conta uma vez. A semana sem nenhuma venda
 * fica fora: quem parou de vender aparece na M1 e na M6, e aqui so esconderia
 * o ritmo de quem usa.
 */
function weeklySalesPerActiveStore(
  companies: readonly CompanyMetricFacts[],
  { period }: MetricsContext,
): PlatformMetric {
  const weeks = completeWeeksOf(period)
  if (weeks.length === 0) return noData(M4, 'no_complete_week', 0, 0)

  const activeStoreWeeks = companies.flatMap((company) => {
    const sales = salesThatCount(company)
    return weeks
      .map((week) => countSales(sales.filter((s) => s.day >= week.from && s.day <= week.to)))
      .filter((count) => count > 0)
  })
  return activeStoreWeeks.length === 0
    ? noData(M4, 'no_sales', 0, 0)
    : measured(
        M4,
        activeStoreWeeks.reduce((a, b) => a + b, 0),
        activeStoreWeeks.length,
      )
}

function turnsWithoutCorrection(companies: readonly CompanyMetricFacts[]): PlatformMetric {
  const turns = companies.flatMap((c) => ownTurns(c.aiTurns))
  const count = (facts: readonly AiTurnFacts[]) => facts.reduce((n, t) => n + t.turns, 0)
  const total = count(turns)
  return total === 0
    ? noData(M5, 'no_turns', 0, 0)
    : measured(
        M5,
        count(turns.filter((t) => t.outcome !== 'failed' && t.outcome !== 'corrected')),
        total,
      )
}

/**
 * Quem paga, ou deve e ainda usa. Teste nao e receita: incluir quem testou e
 * nao assinou misturaria conversao com perda de cliente.
 */
const isPaying = (status: SubscriptionStatus): boolean =>
  status === 'active' || status === 'overdue'
const isLost = (status: SubscriptionStatus): boolean =>
  status === 'restricted' || status === 'cancelled'

/** A situacao no inicio do periodo e as mudancas dentro dele. */
function subscriptionDuring(
  company: CompanyMetricFacts,
  { period, timeZone }: MetricsContext,
): { readonly atStart: SubscriptionStatus | undefined; readonly changes: SubscriptionStatus[] } {
  const changes = (company.subscription?.statusChanges ?? []).map((c) => ({
    status: c.status,
    day: diaNoFuso(c.changedAt, timeZone),
  }))
  return {
    atStart: changes.findLast((c) => c.day < period.from)?.status,
    changes: changes.filter((c) => c.day >= period.from && c.day <= period.to).map((c) => c.status),
  }
}

/** Bloqueada e regularizada no mesmo mes conta: a definicao e "bloqueadas no mes". */
function monthlyChurn(
  companies: readonly CompanyMetricFacts[],
  ctx: MetricsContext,
): PlatformMetric {
  const activeAtStart = companies
    .map((c) => subscriptionDuring(c, ctx))
    .filter((s) => s.atStart !== undefined && isPaying(s.atStart))
  return activeAtStart.length === 0
    ? noData(M6, 'no_active_subscriptions', 0, 0)
    : measured(M6, activeAtStart.filter((s) => s.changes.some(isLost)).length, activeAtStart.length)
}

const BRL_MICROS_PER_CENT = 10_000

/** A mensalidade cheia do plano, se a loja foi pagante em algum momento do periodo. */
function feeBrlMicros(company: CompanyMetricFacts, ctx: MetricsContext): number | undefined {
  if (company.subscription === null) return undefined
  const { atStart, changes } = subscriptionDuring(company, ctx)
  const wasPaying = [...(atStart === undefined ? [] : [atStart]), ...changes].some(isPaying)
  const plan = planoPorCodigo(company.subscription.planCode)
  return wasPaying && plan !== undefined ? plan.monthlyPriceCents * BRL_MICROS_PER_CENT : undefined
}

/**
 * A M7, de uma loja ou de varias. Entre varias e a soma do custo sobre a soma
 * das mensalidades, e a loja pagante que nao usou o Buddy entra com custo zero.
 *
 * Turno sem preco fica fora da soma: a contagem dele sai em `aiUsage`, e com ela
 * acima de zero o numero e um piso.
 */
export function aiCostShare(
  companies: readonly CompanyMetricFacts[],
  ctx: MetricsContext,
): PlatformMetric {
  const paying = companies.flatMap((company) => {
    const fee = feeBrlMicros(company, ctx)
    return fee === undefined ? [] : [{ fee, turns: ownTurns(company.aiTurns) }]
  })
  const fees = paying.reduce((total, p) => total + p.fee, 0)
  const usage = summarizeAiUsage(paying.flatMap((p) => p.turns))

  if (paying.length === 0) return noData(M7, 'no_subscription_fee', null, 0)
  if (usage.turns === 0) return noData(M7, 'no_turns', 0, fees)
  if (usage.costUsdMicros === null) return noData(M7, 'no_priced_turns', null, fees)
  if (ctx.brlMicrosPerUsd === undefined) return noData(M7, 'no_exchange_rate', null, fees)
  return measured(M7, usdToBrlMicros(usage.costUsdMicros, ctx.brlMicrosPerUsd), fees)
}
