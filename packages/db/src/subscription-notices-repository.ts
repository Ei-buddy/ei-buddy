import type { SubscriptionNotices } from '@na-regua/core'
import type { Sql } from 'postgres'
import { withTenant } from './tenant.js'

/**
 * Os avisos da mensalidade no banco — RF-111, RF-116, NR-262.
 *
 * Tudo dentro do tenant da loja avisada. `users` so aparece para quem tem
 * vinculo VISIVEL, e o vinculo e isolado por loja: a consulta dos donos nao
 * alcanca a equipe de mais ninguem.
 */
export function createSubscriptionNotices(sql: Sql): SubscriptionNotices {
  return {
    jaAvisou: async ({ companyId, kind, reference }) => {
      const linhas = await withTenant(
        sql,
        companyId,
        (tx) => tx<{ um: number }[]>`
          SELECT 1 AS um FROM subscription_notices
           WHERE company_id = ${companyId} AND kind = ${kind} AND reference_date = ${reference}
        `,
      )
      return linhas.length > 0
    },

    registrar: async ({ companyId, kind, reference, sentAt }) => {
      await withTenant(
        sql,
        companyId,
        /* Duas varreduras ao mesmo tempo registram a mesma linha: a segunda
           nao tem o que fazer, e nao e erro. */
        (tx) => tx`
          INSERT INTO subscription_notices (company_id, kind, reference_date, sent_at)
          VALUES (${companyId}, ${kind}, ${reference}, ${sentAt})
          ON CONFLICT DO NOTHING
        `,
      )
    },

    destinatarios: async (companyId) =>
      withTenant(sql, companyId, async (tx) => {
        const [loja] = await tx<{ nome: string }[]>`
          SELECT COALESCE(NULLIF(trade_name, ''), legal_name) AS nome
            FROM companies WHERE id = ${companyId}
        `
        const donos = await tx<{ nome: string; email: string }[]>`
          SELECT u.name AS nome, u.email
            FROM company_users cu
            JOIN users u ON u.id = cu.user_id
           WHERE cu.company_id = ${companyId}
             AND cu.role = 'owner'
             AND cu.is_active
             AND u.is_active
           ORDER BY cu.created_at, u.id
        `
        return {
          loja: loja?.nome ?? 'sua loja',
          donos: donos.map((d) => ({ nome: d.nome, email: d.email })),
        }
      }),
  }
}
