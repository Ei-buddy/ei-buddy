import type { CompanyMetricFacts, CompanyMetrics, PlatformMetrics } from '@na-regua/core'
import type { Sql } from 'postgres'
import { withTenant } from './tenant.js'

/**
 * Os fatos das metricas do produto — NR-410, FR-022, FR-023.
 *
 * So chama as funcoes da migration 0066. Dentro do `jsonb`, numero chega como
 * numero e data como texto: a conversao de data acontece aqui, na borda.
 */

type WithTextDate<T, K extends keyof T> = Omit<T, K> & { readonly [P in K]: string }

type FactsRow = {
  company_id: string
  company_name: string
  is_test: boolean
  is_active: boolean
  deleted_at: Date | null
  created_at: Date
  data_completed_at: Date | null
  plan_code: string | null
  subscription_status: NonNullable<CompanyMetricFacts['subscription']>['status'] | null
  /* `jsonb_agg` sem linha nenhuma devolve nulo, e nao lista vazia. */
  status_changes:
    | WithTextDate<
        NonNullable<CompanyMetricFacts['subscription']>['statusChanges'][number],
        'changedAt'
      >[]
    | null
  products: WithTextDate<CompanyMetricFacts['products'][number], 'firstAt'>[] | null
  sales: WithTextDate<CompanyMetricFacts['sales'][number], 'firstAt'>[] | null
  ai_turns: CompanyMetricFacts['aiTurns'][number][] | null
}

const toFacts = (row: FactsRow): CompanyMetricFacts => ({
  companyId: row.company_id,
  companyName: row.company_name,
  isTest: row.is_test,
  isActive: row.is_active,
  deletedAt: row.deleted_at,
  createdAt: row.created_at,
  dataCompletedAt: row.data_completed_at,
  subscription:
    row.plan_code === null || row.subscription_status === null
      ? null
      : {
          planCode: row.plan_code,
          status: row.subscription_status,
          statusChanges: (row.status_changes ?? []).map((c) => ({
            ...c,
            changedAt: new Date(c.changedAt),
          })),
        },
  products: (row.products ?? []).map((p) => ({ ...p, firstAt: new Date(p.firstAt) })),
  sales: (row.sales ?? []).map((s) => ({ ...s, firstAt: new Date(s.firstAt) })),
  aiTurns: row.ai_turns ?? [],
})

export function createPlatformMetrics(sql: Sql): PlatformMetrics {
  return {
    readFacts: async (requestedBy, { from, to, timeZone, stores }) => {
      const rows = await sql<FactsRow[]>`
        SELECT * FROM platform_metrics_facts(
          ${requestedBy}, ${timeZone}, ${from}, ${to}, ${sql.json({ from, to, stores })}
        )
      `
      return rows.map(toFacts)
    },

    markTestCompany: async (requestedBy, companyId, isTest) => {
      const [row] = await sql<{ result: 'changed' | 'unchanged' | 'not_found' }[]>`
        SELECT platform_company_mark_test(${requestedBy}, ${companyId}, ${isTest}) AS result
      `
      if (row === undefined) throw new Error('platform_company_mark_test nao respondeu.')
      return row.result
    },
  }
}

/** Uma loja, no contexto dela — a rotina do resumo semanal (NR-406). */
export function createCompanyMetrics(sql: Sql): CompanyMetrics {
  return {
    factsOf: async (companyId, { from, to, timeZone }) => {
      const [row] = await withTenant(
        sql,
        companyId,
        (tx) => tx<FactsRow[]>`
          SELECT * FROM company_metric_facts(${companyId}, ${timeZone}, ${from}, ${to})
        `,
      )
      return row === undefined ? undefined : toFacts(row)
    },
  }
}
