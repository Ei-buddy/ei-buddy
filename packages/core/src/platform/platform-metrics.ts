import type {
  AiUsage,
  CompanyAiUsage,
  PlatformMetricsOutput,
  PlatformMetricsQuery,
} from '@na-regua/contracts'
import { AppError } from '../app-error.js'
import type { CompanyId, UserId } from '../context.js'
import { diaNoFuso } from '../dia-no-fuso.js'
import type { PlatformAdminAccess } from '../ports/platform-admin.js'
import type { CompanyMetricFacts, PlatformMetrics } from '../ports/platform-metrics.js'
import { platformAdminTurns, summarizeAiUsage } from './ai-usage.js'
import { aiCostShare, calculateMetrics, type MetricsContext } from './calculate-metrics.js'
import { byLongestStalled, companyFunnel } from './company-funnel.js'
import { resolveMonthPeriod } from './metrics-period.js'

export type PlatformMetricsDeps = {
  readonly platformAdmin: Pick<PlatformAdminAccess, 'isPlatformAdmin'>
  readonly platformMetrics: PlatformMetrics
  readonly metricsSettings: MetricsSettings
}

export type MetricsSettings = {
  /** O fuso das lojas: ainda nao ha fuso por empresa. */
  readonly timeZone: string
  /** Milionesimos de real por dolar, configurados. Ausente = M7 sem dado. */
  readonly brlMicrosPerUsd?: number | undefined
}

async function assertPlatformAdmin(deps: PlatformMetricsDeps, userId: UserId): Promise<void> {
  if (!(await deps.platformAdmin.isPlatformAdmin(userId))) {
    throw AppError.forbidden('Somente Super Admin vê as métricas da plataforma.')
  }
}

/**
 * M1 a M7, o funil por loja e o custo de IA — FR-021 a FR-025.
 *
 * As metricas sao do mes pedido; o funil e sempre o retrato de agora, porque
 * serve para ligar hoje para quem parou.
 */
export async function readPlatformMetrics(
  deps: PlatformMetricsDeps,
  requestedBy: UserId,
  query: PlatformMetricsQuery,
  now: Date,
): Promise<PlatformMetricsOutput> {
  await assertPlatformAdmin(deps, requestedBy)

  const { timeZone, brlMicrosPerUsd } = deps.metricsSettings
  const today = diaNoFuso(now, timeZone)
  const period = resolveMonthPeriod(query.month, today)
  const everyCompany = await deps.platformMetrics.readFacts(requestedBy, {
    from: period.from,
    to: period.to,
    timeZone,
    stores: query.stores,
  })

  /* No mes antigo contam so as lojas que ja existiam nele, como na M3 — TRI-011. */
  const inPeriod = everyCompany.filter((c) => diaNoFuso(c.createdAt, timeZone) <= period.to)
  const testCount = inPeriod.filter((c) => c.isTest).length
  const companies = everyCompany.filter((c) => c.isTest === (query.stores === 'test'))
  const ctx: MetricsContext = { period, timeZone, brlMicrosPerUsd }
  const turns = companies.flatMap((c) => c.aiTurns)

  return {
    period: {
      month: period.month,
      from: period.from,
      to: period.to,
      isPartial: period.isPartial,
    },
    stores: query.stores,
    storeCounts: { real: inPeriod.length - testCount, test: testCount },
    metrics: [...calculateMetrics(companies, ctx)],
    funnel: companies.map((c) => companyFunnel(c, today, timeZone)).toSorted(byLongestStalled),
    aiUsage: {
      total: summarizeAiUsage(turns),
      platformAdminTotal: summarizeAiUsage(platformAdminTurns(turns)),
      byCompany: companies
        .filter((c) => c.aiTurns.length > 0)
        .map((c) => companyAiUsage(c, ctx))
        .toSorted((a, b) => costOf(b.usage) - costOf(a.usage)),
    },
  }
}

const costOf = (usage: AiUsage): number => usage.costUsdMicros ?? 0

const companyAiUsage = (company: CompanyMetricFacts, ctx: MetricsContext): CompanyAiUsage => ({
  companyId: company.companyId,
  companyName: company.companyName,
  usage: summarizeAiUsage(company.aiTurns),
  platformAdminUsage: summarizeAiUsage(platformAdminTurns(company.aiTurns)),
  costShare: aiCostShare([company], ctx),
})

/**
 * Marca ou desmarca uma loja como de teste — FR-024, historia 23.
 *
 * Repetir a mesma marca e sucesso e nao cria segundo registro na trilha.
 */
export async function markTestCompany(
  deps: PlatformMetricsDeps,
  requestedBy: UserId,
  companyId: CompanyId,
  isTest: boolean,
): Promise<void> {
  await assertPlatformAdmin(deps, requestedBy)
  const result = await deps.platformMetrics.markTestCompany(requestedBy, companyId, isTest)
  if (result === 'not_found') throw AppError.notFound('Empresa não encontrada.')
}
