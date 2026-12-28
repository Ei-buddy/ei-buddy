import type { AmbienteFiscal } from '@na-regua/contracts'
import { JANELA_DO_ENVIO_MS } from '@na-regua/core'
import type { Sql } from 'postgres'
import { withPlatformScope } from './tenant.js'

/**
 * Ids de todas as empresas, sem tenant no contexto — NR-062 T056.
 *
 * `SELECT` cru em `companies` LANCA no papel da aplicacao: a politica raiz
 * usa `current_company_id()`, e consulta sem `app.company_id` e falha
 * fechada (RF-121). O job de expurgo precisa da lista inteira, e nao pode
 * ganhar `BYPASSRLS` so por isso.
 *
 * A saida e a funcao `list_company_ids` (migration 0020): `SECURITY DEFINER`
 * estreita, `search_path` fixo, so a coluna `id`. Nunca `legal_name`,
 * `cnpj` nem `email`. Molde de `auth_cnpj_taken`.
 *
 * Instanciada so na composicao do worker (`listTenantIds`).
 */
export async function listCompanyIds(sql: Sql): Promise<readonly string[]> {
  const linhas = await withPlatformScope(
    sql,
    (tx) => tx<{ id: string }[]>`SELECT id FROM list_company_ids()`,
  )
  return linhas.map((l) => l.id)
}

/**
 * As lojas com NFC-e pedida e parada, para o worker retomar — TRI-039. Pela mesma
 * saida estreita (migration 0070): so o id da loja, e nada da nota.
 */
export async function listCompaniesWithPendingInvoices(
  sql: Sql,
  ambiente: AmbienteFiscal,
): Promise<readonly string[]> {
  const rows = await withPlatformScope(
    sql,
    (tx) => tx<{ id: string }[]>`
      SELECT id FROM list_companies_with_pending_invoices(
        ${ambiente}, now() - ${JANELA_DO_ENVIO_MS} * interval '1 millisecond'
      )
    `,
  )
  return rows.map((r) => r.id)
}
