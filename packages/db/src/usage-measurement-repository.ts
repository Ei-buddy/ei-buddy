import type {
  UsageMeasurement,
  UsageMeasurementChange,
  UsageMeasurementSwitch,
} from '@na-regua/core'
import type { Sql } from 'postgres'
import { withTenant } from './tenant.js'

/** Quem pode ser medido, conferido a cada lote de eventos — NR-412, migration 0067. */
export function createUsageMeasurement(sql: Sql): UsageMeasurement {
  return {
    isMeasured: async ({ companyId, userId }, at) => {
      /* Com a loja no contexto: a funcao le os acessos do Super Admin, e a 0066 so
         deixa ler os da propria loja. */
      const [row] = await withTenant(
        sql,
        companyId,
        (tx) => tx<{ can_be_measured: boolean }[]>`
          SELECT company_usage_can_be_measured(${companyId}, ${userId}, ${at}) AS can_be_measured
        `,
      )
      return row?.can_be_measured === true
    },
  }
}

/** O pedido da loja, registrado pelo Super Admin — FR-032. */
export function createUsageMeasurementSwitch(sql: Sql): UsageMeasurementSwitch {
  return {
    read: async (requestedBy, companyId) => {
      const [row] = await sql<{ is_measured: boolean | null }[]>`
        SELECT platform_company_usage_measured(${requestedBy}, ${companyId}) AS is_measured
      `
      return row?.is_measured ?? undefined
    },

    set: async (requestedBy, companyId, isMeasured) => {
      const [row] = await sql<{ result: UsageMeasurementChange }[]>`
        SELECT platform_company_set_usage_measured(${requestedBy}, ${companyId}, ${isMeasured}) AS result
      `
      if (row === undefined) throw new Error('platform_company_set_usage_measured nao respondeu.')
      return row.result
    },
  }
}
