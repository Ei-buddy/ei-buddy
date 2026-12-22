import type { LowStockNotices } from '@na-regua/core'
import type { Sql } from 'postgres'
import { withTenant } from './tenant.js'

type Linha = {
  id: string
  description: string
  unit_of_measure: string
  stock: number
  min_stock: number
}

/** O que o resumo de estoque baixo le e lembra — RF-026, NR-272. */
export function createLowStockNotices(sql: Sql): LowStockNotices {
  return {
    newlyBelowMinimum: async (companyId) =>
      withTenant(sql, companyId, async (tx) => {
        /* Reposto, ou sem minimo agora: a proxima queda e um aviso novo. */
        await tx`
          UPDATE products SET low_stock_notified_at = NULL
           WHERE low_stock_notified_at IS NOT NULL
             AND (min_stock = 0 OR stock >= min_stock)
        `
        const linhas = await tx<Linha[]>`
          SELECT id, description, unit_of_measure, stock, min_stock
            FROM products
           WHERE deleted_at IS NULL
             AND is_active
             AND min_stock > 0
             AND stock < min_stock
             AND low_stock_notified_at IS NULL
           /* O que mais falta, em proporcao, vem primeiro. */
           ORDER BY stock::numeric / min_stock, description, id
        `
        return linhas.map((l) => ({
          id: l.id,
          description: l.description,
          unitOfMeasure: l.unit_of_measure,
          stock: Number(l.stock),
          minStock: Number(l.min_stock),
        }))
      }),

    markNotified: async (companyId, productIds, at) => {
      if (productIds.length === 0) return
      await withTenant(
        sql,
        companyId,
        (tx) => tx`
          UPDATE products SET low_stock_notified_at = ${at}
           WHERE id = ANY(${productIds as string[]}::uuid[])
        `,
      )
    },
  }
}
