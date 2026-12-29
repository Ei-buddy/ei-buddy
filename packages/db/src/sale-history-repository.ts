import type { AmbienteFiscal, PaymentMethod } from '@na-regua/contracts'
import type { FiltroDoHistorico, SaleHistoryRepository, VendaDoHistorico } from '@na-regua/core'
import type { Sql, TransactionSql } from 'postgres'
import {
  descontoDoQueFicou,
  impostoComNota,
  liquidoComNota,
  semDevolucao,
  vendasComImposto,
} from './imposto-da-venda.js'
import { withTenant } from './tenant.js'

/**
 * O historico de vendas — NR-027, US-021.
 *
 * Existia `POST /sales` e mais nada: a venda entrava no banco e nao havia por
 * onde le-la. A tela de vendas mostrava `lib/mock-data`, entao o lojista
 * fechava uma venda e o historico continuava sendo o de outra pessoa.
 *
 * ## Itens e pagamentos vem AGREGADOS, e nao em consulta separada
 *
 * Uma venda tem poucos itens e poucos pagamentos, mas uma pagina tem vinte
 * vendas. Buscar os filhos numa segunda consulta por venda daria quarenta e uma
 * idas ao banco para uma tela — o problema classico de N+1, que so aparece
 * quando a loja cresce. `json_agg` num `LATERAL` resolve numa consulta so.
 *
 * ## O fuso e argumento, como nos relatorios
 *
 * "Vendas de 15 de marco" e uma pergunta com fuso embutido: uma venda das 21h30
 * em Sao Paulo e 16 de marco em UTC. O mesmo motivo, a mesma solucao — o fuso
 * vem da `TZ`, que ja e a fonte unica do sistema.
 */

const numero = (v: unknown): number => Number(v)

type LinhaVenda = {
  id: string
  number: string
  created_at: Date
  customer_id: string | null
  customer_name: string | null
  status: string
  gross_amount_cents: string
  discount_cents: string
  net_amount_cents: string
  tax_amount_cents: string
  card_fee_amount_cents: string
  returned_amount_cents: string
  change_cents: string
  itens: {
    product_id: string | null
    description: string
    quantity: number
    returned_quantity: number
    unit_price_cents: string
    total_cents: string
  }[]
  pagamentos: { method: string; amount_cents: string; installments: number | null }[]
  invoice_number: number | null
  invoice_access_key: string | null
  invoice_environment: AmbienteFiscal | null
  invoice_status: string | null
}

type LinhaResumo = {
  total_geral: string
  resumo_contagem: string
  resumo_bruto: string
  resumo_liquido: string
  resumo_tarifa: string
  resumo_desconto: string
  resumo_imposto: string
}

const paraVenda = (l: LinhaVenda): VendaDoHistorico => ({
  id: l.id,
  number: numero(l.number),
  soldAt: l.created_at.toISOString(),
  customerId: l.customer_id,
  customerName: l.customer_name,
  status: l.status as VendaDoHistorico['status'],
  grossAmountCents: numero(l.gross_amount_cents),
  discountCents: numero(l.discount_cents),
  netAmountCents: numero(l.net_amount_cents),
  taxAmountCents: numero(l.tax_amount_cents),
  cardFeeAmountCents: numero(l.card_fee_amount_cents),
  returnedAmountCents: numero(l.returned_amount_cents),
  /* Troco devolvido em dinheiro — o comprovante mostra (NR-156). */
  changeCents: numero(l.change_cents),
  /* `json_agg` sobre conjunto vazio devolve NULL, e nao `[]`. Com o `LATERAL`
     em `LEFT JOIN`, a venda sem item chega aqui com `itens` nulo — o `?? []` e
     o que impede um `.map` de undefined na venda cancelada sem filhos. */
  items: (l.itens ?? []).map((i) => ({
    productId: i.product_id,
    description: i.description,
    quantity: i.quantity,
    returnedQuantity: i.returned_quantity,
    unitPriceCents: numero(i.unit_price_cents),
    totalCents: numero(i.total_cents),
  })),
  payments: (l.pagamentos ?? []).map((p) => ({
    method: p.method as PaymentMethod,
    amountCents: numero(p.amount_cents),
    installments: p.installments,
  })),
  invoiceNumber: l.invoice_number,
  invoiceAccessKey: l.invoice_access_key,
  /* So com nota: a rejeitada tem linha e nao tem numero, e nao e nota. */
  invoiceEnvironment: l.invoice_number === null ? null : l.invoice_environment,
  isInvoiceInContingency: l.invoice_status === 'contingency',
})

/**
 * A venda que entra nos totais do topo — a mesma regra dos relatorios: a
 * cancelada nao aconteceu e a devolvida inteira voltou. As duas continuam na
 * LISTA, porque o lojista precisa ver o que cancelou ou recebeu de volta.
 */
const conta = (tx: TransactionSql) => tx`v.status NOT IN ('cancelled', 'returned')`

export function createSaleHistoryRepository(
  sql: Sql,
  timeZone: string,
  /** A lista mostra, e o imposto conta, so a nota deste ambiente — NR-264. */
  ambiente: AmbienteFiscal,
): SaleHistoryRepository {
  /** O SELECT compartilhado pela lista e pela busca de uma venda so. */
  const colunas = (tx: TransactionSql) => tx`
    s.id, s.number, s.created_at, s.customer_id, c.name AS customer_name, s.status,
    s.gross_amount_cents, s.discount_cents, ${liquidoComNota(tx, ambiente)} AS net_amount_cents,
    ${impostoComNota(tx, ambiente)} AS tax_amount_cents, s.card_fee_amount_cents,
    s.returned_amount_cents, s.change_cents,
    i.itens, p.pagamentos,
    nf.number AS invoice_number, nf.access_key AS invoice_access_key,
    nf.environment AS invoice_environment, nf.status AS invoice_status
  `

  /*
   * Os filhos por `LATERAL`, e nao por `JOIN` direto.
   *
   * Com `JOIN` a `sales` se multiplicaria por item e por pagamento — uma venda
   * de 3 itens e 2 pagamentos viraria 6 linhas, e `LIMIT 20` cortaria no meio
   * de uma venda. O `LATERAL` agrega antes de juntar, entao cada venda continua
   * sendo uma linha.
   */
  const filhos = (tx: TransactionSql) => tx`
    LEFT JOIN customers c ON c.id = s.customer_id
    LEFT JOIN LATERAL (
      SELECT json_agg(
               json_build_object(
                 'product_id', si.product_id,
                 'description', si.description,
                 'quantity', si.quantity,
                 'returned_quantity', si.returned_quantity,
                 'unit_price_cents', si.unit_price_cents,
                 'total_cents', si.total_cents
               ) ORDER BY si.created_at, si.id
             ) AS itens
      FROM sale_items si WHERE si.sale_id = s.id
    ) i ON true
    LEFT JOIN LATERAL (
      SELECT json_agg(
               json_build_object(
                 'method', pg.method,
                 'amount_cents', pg.amount_cents,
                 'installments', pg.installments
               ) ORDER BY pg.created_at, pg.id
             ) AS pagamentos
      FROM payments pg WHERE pg.sale_id = s.id
    ) p ON true
    LEFT JOIN invoices nf
      ON nf.sale_id = s.id AND nf.status <> 'cancelled' AND nf.environment = ${ambiente}
  `

  /** O que a pessoa pediu para ver. A lista e o resumo filtram igual, por aqui. */
  const recorte = (tx: TransactionSql, filtro: FiltroDoHistorico) => tx`
    WHERE TRUE
    ${
      filtro.from === undefined
        ? tx``
        : tx`AND s.created_at >= (${filtro.from}::date)::timestamp AT TIME ZONE ${timeZone}`
    }
    ${
      filtro.to === undefined
        ? tx``
        : tx`AND s.created_at < (${filtro.to}::date + 1)::timestamp AT TIME ZONE ${timeZone}`
    }
    ${
      filtro.termo === undefined
        ? tx``
        : tx`AND (
              s.customer_id IN (
                SELECT id FROM customers WHERE name ILIKE ${'%' + filtro.termo + '%'}
              )
              OR s.number::text = ${filtro.termo}
              OR s.id IN (
                SELECT sale_id FROM sale_items WHERE description ILIKE ${'%' + filtro.termo + '%'}
              )
            )`
    }
    ${filtro.customerId === undefined ? tx`` : tx`AND s.customer_id = ${filtro.customerId}`}
  `

  return {
    /**
     * A pagina, e o resumo do periodo inteiro — numa consulta so (NR-297).
     *
     * O resumo era janela (`OVER ()`) sobre as linhas ja com os filhos. Janela le o
     * conjunto TODO antes do `LIMIT`: para mostrar as quatro ultimas vendas na tela
     * inicial, uma loja com 100 mil montava o JSON dos itens das 100 mil, e
     * esperava dois segundos.
     *
     * Agora o recorte e lido uma vez, so com as colunas da conta; o resumo soma
     * sobre ele e a pagina busca os filhos das vinte linhas que vao para a tela. O
     * `FILTER` tira a cancelada e a devolvida dos totais; as duas continuam
     * APARECENDO na lista, porque o lojista precisa ver o que cancelou.
     *
     * O resumo e o lado esquerdo do `LEFT JOIN`: pagina alem do fim vem vazia e
     * ainda assim diz o total. Antes ela dizia zero.
     */
    list: async (companyId, filtro: FiltroDoHistorico) =>
      withTenant(sql, companyId, async (tx) => {
        const linhas = await tx<(LinhaResumo & (LinhaVenda | { id: null }))[]>`
          WITH recorte AS MATERIALIZED (
            SELECT s.id, s.number, s.created_at, s.status, s.gross_amount_cents,
                   s.discount_cents, s.tax_amount_cents, s.card_fee_amount_cents,
                   s.net_amount_cents, s.returned_amount_cents
            FROM sales s
            ${recorte(tx, filtro)}
          ),
          ${vendasComImposto(tx, ambiente)},
          resumo AS (
            SELECT count(*) AS total_geral,
                   count(*) FILTER (WHERE ${conta(tx)}) AS resumo_contagem,
                   COALESCE(SUM(v.gross_amount_cents - v.returned_amount_cents)
                     FILTER (WHERE ${conta(tx)}), 0) AS resumo_bruto,
                   COALESCE(SUM(${semDevolucao(tx, tx`v.liquido_cents`)})
                     FILTER (WHERE ${conta(tx)}), 0) AS resumo_liquido,
                   COALESCE(SUM(v.card_fee_amount_cents)
                     FILTER (WHERE ${conta(tx)}), 0) AS resumo_tarifa,
                   COALESCE(SUM(${descontoDoQueFicou(tx)})
                     FILTER (WHERE ${conta(tx)}), 0) AS resumo_desconto,
                   COALESCE(SUM(${semDevolucao(tx, tx`v.imposto_cents`)})
                     FILTER (WHERE ${conta(tx)}), 0) AS resumo_imposto
            FROM vendas v
          ),
          pagina AS (
            SELECT s.* FROM (
              SELECT id FROM recorte
              ORDER BY created_at DESC, number DESC
              LIMIT ${filtro.limite} OFFSET ${filtro.offset}
            ) p JOIN sales s ON s.id = p.id
          )
          SELECT r.*, ${colunas(tx)}
          FROM resumo r
          LEFT JOIN pagina s ON true
          ${filhos(tx)}
          ORDER BY s.created_at DESC, s.number DESC
        `
        const resumo = linhas[0]

        return {
          vendas: linhas.filter((l): l is LinhaResumo & LinhaVenda => l.id !== null).map(paraVenda),
          total: numero(resumo?.total_geral ?? 0),
          resumo: {
            salesCount: numero(resumo?.resumo_contagem ?? 0),
            grossCents: numero(resumo?.resumo_bruto ?? 0),
            netCents: numero(resumo?.resumo_liquido ?? 0),
            cardFeeCents: numero(resumo?.resumo_tarifa ?? 0),
            discountCents: numero(resumo?.resumo_desconto ?? 0),
            taxCents: numero(resumo?.resumo_imposto ?? 0),
          },
        }
      }),

    findById: async (companyId, saleId) => {
      const [linha] = await withTenant(
        sql,
        companyId,
        (tx) => tx<LinhaVenda[]>`
          SELECT ${colunas(tx)}
          FROM sales s
          ${filhos(tx)}
          WHERE s.id = ${saleId}
        `,
      )

      return linha === undefined ? undefined : paraVenda(linha)
    },
  }
}
