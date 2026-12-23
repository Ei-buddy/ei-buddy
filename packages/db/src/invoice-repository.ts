import type { AmbienteFiscal, InvoiceIssueResult } from '@na-regua/contracts'
import {
  type InvoiceRequestStore,
  JANELA_DO_ENVIO_MS,
  type SaleInvoiceState,
  VEZ_DE_ENVIAR_MS,
} from '@na-regua/core'
import type { InvoiceStore, NotaGuardada } from '@na-regua/fiscal'
import type { Sql, TransactionSql } from 'postgres'
import { withTenant } from './tenant.js'

/**
 * A guarda de notas — NR-042, RF-045 a RF-054.
 *
 * Implementa `InvoiceStore`, declarada em `fiscal`. O XML fica AQUI e nao no
 * provedor: ele e o documento fiscal, tem guarda legal de cinco anos, e
 * depender da conta do provedor continuar ativa nao e guardar.
 *
 * ## Um ambiente por vez — NR-264
 *
 * A guarda e de UM ambiente, e as notas do outro nao existem para ela: depois
 * da virada para producao, a venda que teve nota de teste pode ter a de
 * verdade, e ninguem cancela em producao uma nota que so existe em
 * homologacao. As de teste continuam no banco, marcadas.
 */

type LinhaNota = {
  sale_id: string
  access_key: string | null
  number: number | null
  series: number
  status: string
  xml: string | null
  danfe_url: string | null
  rejection_code: string | null
  rejection_message: string | null
  issued_at: Date | null
  requested_at: Date | null
  requested_by: string | null
  last_sent_at: Date | null
  withdrawn_at: Date | null
}

const isoOf = (d: Date | null): string | null => (d === null ? null : d.toISOString())

/** Estados em que a venda nao emite mais nada. */
const REVERSED = ['cancelled', 'returned']

/**
 * Trava a venda pela mesma linha que o estorno trava, e ANTES da nota: um dos dois
 * espera o outro, e quem chega depois enxerga o que o primeiro gravou — TRI-038.
 */
async function lockSale(
  tx: TransactionSql,
  saleId: string,
): Promise<{ readonly isReversed: boolean }> {
  const [sale] = await tx<{ status: string }[]>`
    SELECT status FROM sales WHERE id = ${saleId} FOR NO KEY UPDATE
  `
  return { isReversed: sale === undefined || REVERSED.includes(sale.status) }
}

/**
 * A linha do banco de volta para o resultado do contrato.
 *
 * O `status` da tabela tem cinco valores e o do contrato tem tres: `cancelled` e
 * `processing` nao sao desfecho de EMISSAO. Nota cancelada nao volta como
 * resultado de emissao nenhum — quem a procura pela chave esta cancelando, e o
 * adapter ja tratou. Por isso as duas somem das buscas.
 */
function paraResultado(l: LinhaNota): InvoiceIssueResult {
  if (l.status === 'rejected') {
    return {
      status: 'rejected',
      rejection: {
        code: l.rejection_code ?? 'DESCONHECIDO',
        message: l.rejection_message ?? 'Nota rejeitada sem motivo registrado.',
      },
    }
  }

  const comum = {
    accessKey: l.access_key!,
    number: l.number!,
    series: l.series,
    xml: l.xml ?? '',
    issuedAt: (l.issued_at ?? new Date()).toISOString(),
  }

  return l.status === 'contingency'
    ? {
        status: 'contingency',
        ...comum,
        reason: l.rejection_message ?? 'Emitida em contingência.',
      }
    : { status: 'authorized', ...comum, danfeUrl: l.danfe_url ?? '' }
}

/**
 * O que o emissor devolveu em `xml`: o documento, ou o ENDERECO dele no provedor
 * — NR-267. A Focus devolve o endereco (`/arquivos/...`), e e o job que baixa; o
 * emissor falso devolve o documento inteiro.
 */
function documentoOuEndereco(xml: string): { xml: string | null; path: string | null } {
  if (xml === '') return { xml: null, path: null }
  return xml.startsWith('/') ? { xml: null, path: xml } : { xml, path: null }
}

const paraNota = (companyId: string, l: LinhaNota): NotaGuardada => ({
  companyId,
  saleId: l.sale_id,
  resultado: paraResultado(l),
})

export function createInvoiceStore(
  sql: Sql,
  ambiente: AmbienteFiscal,
): InvoiceStore & SaleInvoiceState & InvoiceRequestStore {
  const findRequest = async (
    tx: TransactionSql,
    saleId: string,
  ): Promise<LinhaNota | undefined> => {
    const [row] = await tx<LinhaNota[]>`
      SELECT * FROM invoices
      WHERE sale_id = ${saleId} AND environment = ${ambiente}
      FOR UPDATE
    `
    return row
  }

  return {
    /**
     * O que existe para a venda, a CANCELADA inclusive — NR-265. E o unico
     * lugar que a mostra: quem pede a nota precisa saber que ela ja saiu e foi
     * desfeita, e as outras buscas so falam de nota valendo.
     */
    situationOf: async (companyId, saleId) => {
      const [linha] = await withTenant(
        sql,
        companyId,
        (tx) => tx<LinhaNota[]>`
          SELECT * FROM invoices WHERE sale_id = ${saleId} AND environment = ${ambiente}
        `,
      )
      if (linha === undefined) return undefined
      if (linha.status === 'cancelled') return { status: 'cancelled' }
      if (linha.status === 'processing') {
        return {
          status: 'processing',
          requestedAt: linha.requested_at!.toISOString(),
          isWithdrawn: linha.withdrawn_at !== null,
        }
      }
      const r = paraResultado(linha)
      return r.status === 'rejected'
        ? { status: 'rejected', rejection: r.rejection }
        : { status: r.status }
    },

    open: (companyId, saleId, { requestedAt, requestedBy }) =>
      withTenant(sql, companyId, async (tx) => {
        const { isReversed } = await lockSale(tx, saleId)
        if (isReversed) return { status: 'sale-reversed' }

        const row = await findRequest(tx, saleId)
        const opened = {
          status: 'opened',
          requestedAt: requestedAt.toISOString(),
          requestedBy,
        } as const

        if (row === undefined) {
          await tx`
            INSERT INTO invoices (
              company_id, sale_id, environment, series, status, requested_at, requested_by
            )
            VALUES (
              ${companyId}, ${saleId}, ${ambiente}, 1, 'processing', ${requestedAt}, ${requestedBy}
            )
          `
          return opened
        }

        /* A recusa volta a processar na MESMA linha: nao e documento, e a venda
           nunca fica um instante sem dizer que ha nota a caminho. */
        if (row.status === 'rejected') {
          await tx`
            UPDATE invoices
            SET status = 'processing', rejection_code = NULL, rejection_message = NULL,
                requested_at = ${requestedAt}, requested_by = ${requestedBy},
                last_sent_at = NULL, sending_since = NULL, withdrawn_at = NULL,
                updated_at = now()
            WHERE sale_id = ${saleId} AND environment = ${ambiente}
          `
          return opened
        }

        if (row.status !== 'processing') return { status: 'settled' }

        await tx`
          UPDATE invoices SET withdrawn_at = NULL, updated_at = now()
          WHERE sale_id = ${saleId} AND environment = ${ambiente}
        `
        return {
          status: 'already-open',
          requestedAt: row.requested_at!.toISOString(),
          requestedBy: row.requested_by,
        }
      }),

    beginSending: ({ companyId, saleId, requestedAt, requestedBy }) =>
      withTenant(sql, companyId, async (tx) => {
        const { isReversed } = await lockSale(tx, saleId)
        const row = await findRequest(tx, saleId)

        if (row === undefined) {
          if (isReversed) return { status: 'denied' }
          await tx`
            INSERT INTO invoices (
              company_id, sale_id, environment, series, status,
              requested_at, requested_by, last_sent_at, sending_since
            )
            VALUES (
              ${companyId}, ${saleId}, ${ambiente}, 1, 'processing',
              ${requestedAt}, (SELECT id FROM users WHERE id = ${requestedBy}),
              ${requestedAt}, now()
            )
          `
          return { status: 'granted', lastSentAt: requestedAt, isWithdrawn: false }
        }

        const isThisRequest =
          row.status === 'processing' && row.requested_at?.getTime() === Date.parse(requestedAt)
        if (!isThisRequest) return { status: 'denied' }

        const taken = await tx`
          UPDATE invoices SET sending_since = now(), updated_at = now()
          WHERE sale_id = ${saleId} AND environment = ${ambiente}
            AND (sending_since IS NULL OR sending_since < now() - ${VEZ_DE_ENVIAR_MS} * interval '1 millisecond')
        `
        if (taken.count === 0) return { status: 'busy' }
        return {
          status: 'granted',
          lastSentAt: isoOf(row.last_sent_at),
          isWithdrawn: isReversed || row.withdrawn_at !== null,
        }
      }),

    markSent: async ({ companyId, saleId, requestedAt }) => {
      const [sent] = await withTenant(
        sql,
        companyId,
        (tx) => tx<{ last_sent_at: Date }[]>`
          UPDATE invoices
          SET last_sent_at = clock_timestamp(), sending_since = now(), updated_at = now()
          WHERE sale_id = ${saleId} AND environment = ${ambiente} AND status = 'processing'
            AND requested_at = ${requestedAt} AND withdrawn_at IS NULL
          RETURNING last_sent_at
        `,
      )
      return sent?.last_sent_at.toISOString()
    },

    endSending: async ({ companyId, saleId, requestedAt }) => {
      await withTenant(
        sql,
        companyId,
        (tx) => tx`
          UPDATE invoices SET sending_since = NULL
          WHERE sale_id = ${saleId} AND environment = ${ambiente}
            AND requested_at = ${requestedAt}
        `,
      )
    },

    withdraw: async (companyId, saleId) => {
      const [row] = await withTenant(
        sql,
        companyId,
        (tx) => tx<{ last_sent_at: Date | null }[]>`
          UPDATE invoices SET withdrawn_at = COALESCE(withdrawn_at, now())
          WHERE sale_id = ${saleId} AND environment = ${ambiente} AND status = 'processing'
          RETURNING last_sent_at
        `,
      )
      return row === undefined ? undefined : { lastSentAt: isoOf(row.last_sent_at) }
    },

    closeNotSent: async (companyId, saleId, rejection) => {
      const closed = await withTenant(
        sql,
        companyId,
        (tx) => tx`
          UPDATE invoices
          SET status = 'rejected', rejection_code = ${rejection.code},
              rejection_message = ${rejection.message}, updated_at = now()
          WHERE sale_id = ${saleId} AND environment = ${ambiente} AND status = 'processing'
            AND (last_sent_at IS NULL
                 OR last_sent_at < now() - ${JANELA_DO_ENVIO_MS} * interval '1 millisecond')
        `,
      )
      return closed.count > 0
    },

    /* Mais devagar depois da primeira hora: o provedor que nao voltou ate ali nao
       precisa de uma pergunta a cada dois minutos por nota. */
    listPending: async (companyId) => {
      const rows = await withTenant(
        sql,
        companyId,
        (tx) => tx<(LinhaNota & { sale_status: string })[]>`
          SELECT i.*, s.status AS sale_status
          FROM invoices i
          JOIN sales s ON s.id = i.sale_id
          WHERE i.environment = ${ambiente} AND i.status = 'processing'
            AND i.updated_at < now() - CASE
              WHEN i.requested_at < now() - interval '1 hour' THEN interval '15 minutes'
              ELSE ${JANELA_DO_ENVIO_MS} * interval '1 millisecond'
            END
          ORDER BY i.updated_at, i.id
        `,
      )
      return rows.map((r) => ({
        saleId: r.sale_id,
        requestedAt: r.requested_at!.toISOString(),
        requestedBy: r.requested_by,
        isSaleReversed: REVERSED.includes(r.sale_status),
      }))
    },

    findBySale: async (companyId, saleId) => {
      const [linha] = await withTenant(
        sql,
        companyId,
        (tx) => tx<LinhaNota[]>`
          SELECT * FROM invoices
          WHERE sale_id = ${saleId} AND environment = ${ambiente}
            AND status NOT IN ('processing', 'cancelled')
        `,
      )
      return linha === undefined ? undefined : paraNota(companyId, linha)
    },

    findByAccessKey: async (companyId, accessKey) => {
      const [linha] = await withTenant(
        sql,
        companyId,
        (tx) => tx<LinhaNota[]>`
          SELECT * FROM invoices
          WHERE access_key = ${accessKey} AND environment = ${ambiente} AND status <> 'cancelled'
        `,
      )
      return linha === undefined ? undefined : paraNota(companyId, linha)
    },

    /**
     * Grava, e devolve o VENCEDOR quando houve corrida.
     *
     * O `DO UPDATE` so toca no pedido que espera resposta, ou na recusa quando
     * chega um DOCUMENTO: se duas execucoes emitiram a mesma venda, a primeira
     * nota e a que vale e a segunda nao pode sobrescreve-la. Sobrescrever trocaria
     * a chave de acesso de uma nota que a SEFAZ ja autorizou — e o lojista ficaria
     * com um XML apontando para um documento que nao e o dele.
     *
     * Quem chama devolve o resultado do vencedor, e assim duas emissoes
     * simultaneas dao uma nota so.
     */
    save: async (nota) => {
      const r = nota.resultado
      const emitida = r.status !== 'rejected'
      const documento = documentoOuEndereco(emitida ? r.xml : '')

      const inserted = await withTenant(
        sql,
        nota.companyId,
        (tx) => tx`
          INSERT INTO invoices (
            company_id, sale_id, environment, access_key, number, series, status,
            xml, xml_path, danfe_url, rejection_code, rejection_message, issued_at
          )
          VALUES (
            ${nota.companyId}, ${nota.saleId}, ${ambiente},
            ${emitida ? r.accessKey : null},
            ${emitida ? r.number : null},
            ${emitida ? r.series : 1},
            ${r.status},
            ${documento.xml},
            ${documento.path},
            ${r.status === 'authorized' ? r.danfeUrl : null},
            ${r.status === 'rejected' ? r.rejection.code : null},
            ${
              r.status === 'rejected'
                ? r.rejection.message
                : r.status === 'contingency'
                  ? r.reason
                  : null
            },
            ${emitida ? r.issuedAt : null}
          )
          ON CONFLICT (company_id, sale_id, environment) DO UPDATE SET
            access_key = EXCLUDED.access_key,
            number = EXCLUDED.number,
            series = EXCLUDED.series,
            status = EXCLUDED.status,
            xml = EXCLUDED.xml,
            xml_path = EXCLUDED.xml_path,
            danfe_url = EXCLUDED.danfe_url,
            rejection_code = EXCLUDED.rejection_code,
            rejection_message = EXCLUDED.rejection_message,
            issued_at = EXCLUDED.issued_at,
            sending_since = NULL,
            updated_at = now()
          WHERE invoices.status = 'processing'
             OR (invoices.status = 'rejected' AND EXCLUDED.status <> 'rejected')
        `,
      )

      const [linha] = await withTenant(
        sql,
        nota.companyId,
        (tx) => tx<LinhaNota[]>`
          SELECT * FROM invoices WHERE sale_id = ${nota.saleId} AND environment = ${ambiente}
        `,
      )

      const vencedora = linha === undefined ? nota : paraNota(nota.companyId, linha)
      return { ...vencedora, isNew: inserted.count > 0 }
    },

    /**
     * As em contingencia, da mais antiga para a mais nova — RF-053.
     *
     * `ORDER BY issued_at` e o contrato: a SEFAZ recusa lacuna de numeracao, e
     * reconciliar fora de ordem deixa buracos. O indice
     * `invoices_em_contingencia` serve exatamente esta consulta.
     */
    listContingency: async (companyId) => {
      const linhas = await withTenant(
        sql,
        companyId,
        (tx) => tx<LinhaNota[]>`
          SELECT * FROM invoices
          WHERE company_id = ${companyId} AND environment = ${ambiente} AND status = 'contingency'
          ORDER BY issued_at, sale_id
        `,
      )
      return linhas.map((l) => paraNota(companyId, l))
    },

    /**
     * A nota passou a autorizada — RF-053.
     *
     * Chave e numero NAO mudam: e a mesma nota, e o que mudou foi a SEFAZ
     * confirmar. Por isso o `WHERE` casa pela venda e o `UPDATE` toca apenas o
     * que a confirmacao trouxe.
     */
    markAuthorized: async (companyId, saleId, resultado) => {
      if (resultado.status === 'rejected') return false
      const documento = documentoOuEndereco(resultado.xml)

      const updated = await withTenant(
        sql,
        companyId,
        (tx) => tx`
          UPDATE invoices
          SET status = ${resultado.status},
              danfe_url = ${resultado.status === 'authorized' ? resultado.danfeUrl : null},
              xml = ${documento.xml},
              xml_path = ${documento.path},
              updated_at = now()
          WHERE company_id = ${companyId} AND sale_id = ${saleId} AND environment = ${ambiente}
            AND status = 'contingency'
        `,
      )
      return updated.count > 0
    },

    markCancelled: async (companyId, accessKey, cancelamento) => {
      const documento = documentoOuEndereco(cancelamento.xml)
      await withTenant(
        sql,
        companyId,
        (tx) => tx`
          UPDATE invoices
          SET status = 'cancelled',
              cancellation_protocol = ${cancelamento.protocol},
              cancellation_xml = ${documento.xml},
              cancellation_xml_path = ${documento.path},
              cancelled_at = ${cancelamento.cancelledAt},
              updated_at = now()
          WHERE access_key = ${accessKey} AND environment = ${ambiente}
        `,
      )
    },
  }
}
