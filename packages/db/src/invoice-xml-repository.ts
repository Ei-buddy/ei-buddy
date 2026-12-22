import type { AmbienteFiscal } from '@na-regua/contracts'
import type { InvoiceXmlArchive, XmlPendente } from '@na-regua/core'
import type { Sql, TransactionSql } from 'postgres'
import { withTenant } from './tenant.js'

/**
 * Onde o XML das notas fica guardado — RNF-037, NR-267.
 *
 * So do ambiente em uso, como as outras guardas (NR-264): o arquivo de
 * homologacao mora em outro servidor da Focus, com outro token.
 *
 * As duas tabelas tem o mesmo par de colunas para cada evento
 * (`xml`/`xml_path` e `cancellation_xml`/`cancellation_xml_path`), e e por isso
 * que uma consulta so serve as duas.
 */

type LinhaPendente = {
  kind: XmlPendente['kind']
  event: XmlPendente['event']
  invoice_id: string
  path: string
  access_key: string | null
}

const paraPendente = (l: LinhaPendente): XmlPendente => ({
  kind: l.kind,
  event: l.event,
  invoiceId: l.invoice_id,
  path: l.path,
  accessKey: l.access_key,
})

/** Nome de tabela e de coluna escolhidos AQUI, e nunca vindos de fora. */
const TABELA = { nfce: 'invoices', nfse: 'service_invoices' } as const
const COLUNA = { authorization: 'xml', cancellation: 'cancellation_xml' } as const

export function createInvoiceXmlArchive(sql: Sql, ambiente: AmbienteFiscal): InvoiceXmlArchive {
  return {
    listPending: async (companyId, limit) => {
      const de = (tx: TransactionSql, kind: XmlPendente['kind']) => tx`
        SELECT ${kind}::text AS kind, 'authorization'::text AS event, id AS invoice_id,
               xml_path AS path, access_key, created_at
          FROM ${tx(TABELA[kind])}
         WHERE xml IS NULL AND xml_path IS NOT NULL AND environment = ${ambiente}
        UNION ALL
        SELECT ${kind}::text, 'cancellation'::text, id, cancellation_xml_path, access_key, created_at
          FROM ${tx(TABELA[kind])}
         WHERE cancellation_xml IS NULL AND cancellation_xml_path IS NOT NULL
           AND environment = ${ambiente}
      `
      const linhas = await withTenant(
        sql,
        companyId,
        (tx) => tx<LinhaPendente[]>`
          SELECT kind, event, invoice_id, path, access_key FROM (
            ${de(tx, 'nfce')} UNION ALL ${de(tx, 'nfse')}
          ) p
          ORDER BY created_at, invoice_id, event
          LIMIT ${limit}
        `,
      )
      return linhas.map(paraPendente)
    },

    /* `IS NULL` no WHERE: documento guardado nao se troca. Duas voltas do job ao
       mesmo tempo gravam o mesmo arquivo uma vez so. */
    store: async (companyId, item, xml) => {
      await withTenant(sql, companyId, (tx) => {
        const coluna = tx(COLUNA[item.event])
        return tx`
          UPDATE ${tx(TABELA[item.kind])} SET ${coluna} = ${xml}, updated_at = now()
           WHERE id = ${item.invoiceId} AND ${coluna} IS NULL
        `
      })
    },

    findBySale: async (companyId, saleId, kind) => {
      const [l] = await withTenant(
        sql,
        companyId,
        (tx) => tx<
          { id: string; access_key: string | null; xml: string | null; xml_path: string | null }[]
        >`
          SELECT id, access_key, xml, xml_path FROM ${tx(TABELA[kind])}
           WHERE sale_id = ${saleId} AND environment = ${ambiente}
             /* So nota que saiu: a cancelada continua sendo documento. */
             AND status IN ('authorized', 'contingency', 'cancelled')
        `,
      )
      if (l === undefined) return undefined
      return {
        accessKey: l.access_key,
        xml: l.xml,
        pending:
          l.xml !== null || l.xml_path === null
            ? null
            : {
                kind,
                event: 'authorization',
                invoiceId: l.id,
                path: l.xml_path,
                accessKey: l.access_key,
              },
      }
    },
  }
}
