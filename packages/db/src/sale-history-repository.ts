import type { AmbienteFiscal, PaymentMethod } from '@na-regua/contracts'
import type { FiltroDoHistorico, SaleHistoryRepository, VendaDoHistorico } from '@na-regua/core'
import type { Sql, TransactionSql } from 'postgres'
import { impostoComNota, liquidoComNota } from './imposto-da-venda.js'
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
  total_geral?: string
  resumo_contagem?: string
  resumo_bruto?: string
  resumo_liquido?: string
  resumo_tarifa?: string
  resumo_desconto?: string
  resumo_imposto?: string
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
})

/**
 * A venda que entra nos totais do topo — a mesma regra dos relatorios: a
 * cancelada nao aconteceu e a devolvida inteira voltou. As duas continuam na
 * LISTA, porque o lojista precisa ver o que cancelou ou recebeu de volta.
 */
const conta = (tx: TransactionSql) => tx`s.status NOT IN ('cancelled', 'returned')`

/**
 * O liquido sem a parte devolvida, na mesma proporcao do bruto, e com o
 * imposto so quando ha nota — o mesmo calculo do relatorio de faturamento,
 * para o topo do historico e o painel fecharem com ele.
 */
/* Desconto e imposto na proporcao do que NAO foi devolvido — como o liquido. */
const descontoSemDevolucao = (tx: TransactionSql) =>
  tx`(s.discount_cents - COALESCE(ROUND(s.discount_cents * s.returned_amount_cents::numeric / NULLIF(s.gross_amount_cents, 0)), 0))`

const impostoSemDevolucao = (tx: TransactionSql, ambiente: AmbienteFiscal) =>
  tx`(${impostoComNota(tx, ambiente)} - COALESCE(ROUND(${impostoComNota(tx, ambiente)} * s.returned_amount_cents::numeric / NULLIF(s.gross_amount_cents, 0)), 0))`

const liquidoSemDevolucao = (tx: TransactionSql, ambiente: AmbienteFiscal) =>
  tx`(${liquidoComNota(tx, ambiente)} - COALESCE(ROUND(${liquidoComNota(tx, ambiente)} * s.returned_amount_cents::numeric / NULLIF(s.gross_amount_cents, 0)), 0))`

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
    nf.environment AS invoice_environment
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

  return {
    /**
     * A pagina, o total e o RESUMO, tudo na mesma varredura.
     *
     * As janelas (`OVER ()`) sao calculadas sobre o conjunto filtrado ANTES do
     * `LIMIT` — a mesma propriedade que faz `count(*) OVER ()` devolver 340
     * numa pagina de 20. E o que permite o topo da tela falar do periodo
     * inteiro enquanto a lista mostra vinte linhas.
     *
     * `FILTER` tira a venda cancelada de todos os totais: ela nao aconteceu, e
     * soma-la faria o faturamento contar dinheiro que voltou. Ela continua
     * APARECENDO na lista, porque o lojista precisa ver que cancelou.
     */
    list: async (companyId, filtro: FiltroDoHistorico) => {
      const linhas = await withTenant(
        sql,
        companyId,
        (tx) => tx<LinhaVenda[]>`
          SELECT ${colunas(tx)},
                 count(*) OVER () AS total_geral,
                 count(*) FILTER (WHERE ${conta(tx)}) OVER ()
                   AS resumo_contagem,
                 COALESCE(SUM(s.gross_amount_cents - s.returned_amount_cents)
                   FILTER (WHERE ${conta(tx)}) OVER (), 0) AS resumo_bruto,
                 COALESCE(SUM(${liquidoSemDevolucao(tx, ambiente)})
                   FILTER (WHERE ${conta(tx)}) OVER (), 0) AS resumo_liquido,
                 COALESCE(SUM(s.card_fee_amount_cents)
                   FILTER (WHERE ${conta(tx)}) OVER (), 0) AS resumo_tarifa,
                 COALESCE(SUM(${descontoSemDevolucao(tx)})
                   FILTER (WHERE ${conta(tx)}) OVER (), 0) AS resumo_desconto,
                 COALESCE(SUM(${impostoSemDevolucao(tx, ambiente)})
                   FILTER (WHERE ${conta(tx)}) OVER (), 0) AS resumo_imposto
          FROM sales s
          ${filhos(tx)}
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
                    c.name ILIKE ${'%' + filtro.termo + '%'}
                    OR s.number::text = ${filtro.termo}
                    OR EXISTS (
                      SELECT 1 FROM sale_items si2
                      WHERE si2.sale_id = s.id
                        AND si2.description ILIKE ${'%' + filtro.termo + '%'}
                    )
                  )`
          }
          ${filtro.customerId === undefined ? tx`` : tx`AND s.customer_id = ${filtro.customerId}`}
          ORDER BY s.created_at DESC, s.number DESC
          LIMIT ${filtro.limite} OFFSET ${filtro.offset}
        `,
      )

      return {
        vendas: linhas.map(paraVenda),
        total: numero(linhas[0]?.total_geral ?? 0),
        resumo: {
          salesCount: numero(linhas[0]?.resumo_contagem ?? 0),
          grossCents: numero(linhas[0]?.resumo_bruto ?? 0),
          netCents: numero(linhas[0]?.resumo_liquido ?? 0),
          cardFeeCents: numero(linhas[0]?.resumo_tarifa ?? 0),
          discountCents: numero(linhas[0]?.resumo_desconto ?? 0),
          taxCents: numero(linhas[0]?.resumo_imposto ?? 0),
        },
      }
    },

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
