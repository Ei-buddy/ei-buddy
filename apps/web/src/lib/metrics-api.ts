import type { MetricStores, PlatformMetricsOutput } from '@na-regua/contracts'
import { pedir, type Resultado } from './http'

/** As metricas da plataforma — NR-411, spec 014 (FR-021, FR-024, FR-025). */

export type MetricsFilter = {
  /** `AAAA-MM`. */
  readonly month: string
  readonly stores: MetricStores
}

export const loadPlatformMetrics = ({
  month,
  stores,
}: MetricsFilter): Promise<Resultado<PlatformMetricsOutput>> =>
  pedir(`/api/admin/metricas?${new URLSearchParams({ month, stores })}`)

export const markTestCompany = (companyId: string, isTest: boolean): Promise<Resultado<unknown>> =>
  pedir(`/api/admin/empresas/${encodeURIComponent(companyId)}/teste`, {
    method: 'PUT',
    body: JSON.stringify({ isTest }),
  })

/** O mesmo fuso em que a api fecha o mes: ainda nao ha fuso por loja. */
const STORE_TIME_ZONE = 'America/Sao_Paulo'

/** Um ano e o mes corrente, para comparar com o mesmo mes do ano passado. */
const MONTHS_IN_FILTER = 13

/** Os meses do filtro, do corrente para tras. */
export function monthsToChoose(now: Date): string[] {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: STORE_TIME_ZONE,
    year: 'numeric',
    month: 'numeric',
  }).formatToParts(now)
  const numberOf = (type: 'year' | 'month') => Number(parts.find((p) => p.type === type)?.value)
  const current = numberOf('year') * 12 + numberOf('month') - 1

  return Array.from({ length: MONTHS_IN_FILTER }, (_, back) => {
    const index = current - back
    return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`
  })
}
