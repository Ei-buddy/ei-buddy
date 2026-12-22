import type { CandidatoAReposicao, RestockQueries } from '@na-regua/core'
import type { Sql } from 'postgres'
import { withTenant } from './tenant.js'

type Linha = {
  id: string
  description: string
  internal_code: string
  unit_of_measure: string
  stock: number
  min_stock: number
  vendido: string
}

/**
 * Os candidatos a reposicao — ver `suggestRestock` em `core`.
 *
 * O vendido e por produto, em vendas que nao foram canceladas nem devolvidas
 * inteiras, menos o que voltou na devolucao parcial: o que voltou para a
 * prateleira nao precisa ser recomprado.
 *
 * As vendas do mes se somam UMA vez, e nao uma por produto (NR-297): com 3 mil
 * produtos, a consulta antiga percorria o historico 3 mil vezes.
 */
export function createRestockQueries(sql: Sql): RestockQueries {
  return {
    candidates: async (companyId, since): Promise<readonly CandidatoAReposicao[]> => {
      const linhas = await withTenant(
        sql,
        companyId,
        (tx) => tx<Linha[]>`
          WITH v AS (
            SELECT si.product_id, SUM(si.quantity - si.returned_quantity) AS vendido
              FROM sales s
              JOIN sale_items si ON si.sale_id = s.id
             WHERE s.status NOT IN ('cancelled', 'returned')
               AND s.created_at >= ${since}::date
             GROUP BY si.product_id
          )
          SELECT p.id, p.description, p.internal_code, p.unit_of_measure, p.stock, p.min_stock,
                 COALESCE(v.vendido, 0)::text AS vendido
            FROM products p
            LEFT JOIN v ON v.product_id = p.id
           WHERE p.deleted_at IS NULL
             AND p.is_active
             AND (COALESCE(v.vendido, 0) > 0
                  OR p.stock < 0
                  OR (p.min_stock > 0 AND p.stock < p.min_stock))
        `,
      )
      return linhas.map((l) => ({
        productId: l.id,
        description: l.description,
        internalCode: l.internal_code,
        unitOfMeasure: l.unit_of_measure,
        stock: Number(l.stock),
        minStock: Number(l.min_stock),
        vendido: Number(l.vendido),
      }))
    },
  }
}
