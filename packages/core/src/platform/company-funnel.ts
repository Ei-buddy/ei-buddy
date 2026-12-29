import type { CompanyFunnel, FunnelStep } from '@na-regua/contracts'
import { diasEntre, somarDias } from '@na-regua/domain'
import { diaNoFuso } from '../dia-no-fuso.js'
import type { CompanyMetricFacts } from '../ports/platform-metrics.js'
import { earliest, isClosedCompany, salesThatCount } from './usage-facts.js'

const DAYS_TO_SECOND_WEEK = 7

/**
 * Em que etapa a loja esta e ha quantos dias — FR-025.
 *
 * A etapa atual e a que vem DEPOIS da mais avancada ja cumprida. Quem vende sem
 * ter completado o endereco pulou uma etapa, e nao esta parado nela: ligar para
 * essa loja por causa do cadastro seria alarme falso.
 *
 * A segunda semana conta da primeira venda, e vale qualquer venda do 8o dia em
 * diante: com prazo fixo, a loja que voltou a vender no 20o dia ficaria parada
 * para sempre.
 */
export function companyFunnel(
  company: CompanyMetricFacts,
  today: string,
  timeZone: string,
): CompanyFunnel {
  const sales = salesThatCount(company)
  const firstSaleAt = earliest(sales.map((s) => s.firstAt))
  const secondWeekStart =
    firstSaleAt === null ? null : somarDias(diaNoFuso(firstSaleAt, timeZone), DAYS_TO_SECOND_WEEK)

  const dates: readonly (readonly [FunnelStep, Date | null])[] = [
    ['account_created', company.createdAt],
    ['company_data_completed', company.dataCompletedAt],
    ['first_product', earliest(ownProductDates(company))],
    ['first_sale', firstSaleAt],
    [
      'second_week_sale',
      secondWeekStart === null
        ? null
        : earliest(sales.filter((s) => s.day >= secondWeekStart).map((s) => s.firstAt)),
    ],
  ]

  const furthest = dates.findLastIndex(([, at]) => at !== null)
  const currentStep = dates[furthest + 1]?.[0] ?? null
  const isClosed = isClosedCompany(company)

  /* Na segunda semana, a espera so comeca quando ela pode ser cumprida: quem
     vendeu anteontem nao esta parado. */
  const waitingSince =
    currentStep === 'second_week_sale' && secondWeekStart !== null
      ? secondWeekStart
      : diaNoFuso(dates[furthest]?.[1] ?? company.createdAt, timeZone)

  return {
    companyId: company.companyId,
    companyName: company.companyName,
    isTest: company.isTest,
    isClosed,
    steps: dates.map(([step, at]) => ({ step, completedAt: at?.toISOString() ?? null })),
    currentStep,
    daysStalled:
      isClosed || currentStep === null ? null : Math.max(0, diasEntre(waitingSince, today)),
  }
}

const ownProductDates = (company: CompanyMetricFacts): readonly Date[] =>
  company.products.filter((p) => !p.isByPlatformAdmin).map((p) => p.firstAt)

/** Quem esta parada ha mais tempo primeiro; concluidas e encerradas no fim. */
export const byLongestStalled = (a: CompanyFunnel, b: CompanyFunnel): number =>
  (b.daysStalled ?? -1) - (a.daysStalled ?? -1) || a.companyName.localeCompare(b.companyName)
