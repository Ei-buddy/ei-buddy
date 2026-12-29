import type { AmbienteFiscal } from '@na-regua/contracts'
import type { TransactionSql } from 'postgres'

/**
 * Imposto sobre a venda so existe com nota emitida.
 *
 * A venda grava `tax_amount_cents` quando fecha — a previsao pela regra
 * tributaria da loja. Mas o imposto sobre a venda so nasce quando a nota sai:
 * venda sem nota autorizada (ou em contingencia) nao tem imposto a abater, e
 * tira-lo do liquido fazia o painel e o DRE mostrarem menos do que a loja
 * recebeu.
 *
 * Calculado na LEITURA, e nao regravado na venda: a nota pode sair dias depois
 * do fechamento, e se for cancelada o imposto volta a nao existir. O que esta
 * gravado continua sendo a previsao, e o fragmento decide se ela vale.
 *
 * ## Vale a nota do ambiente em uso — NR-264
 *
 * Depois de virar para producao, a nota de homologacao daquela venda e so um
 * teste que ficou guardado: nao gera imposto. A de PRODUCAO conta sempre, mesmo
 * se o servidor voltar para homologacao: ela existe para o fisco.
 *
 * ## NFC-e ou NFS-e
 *
 * A venda de servico tem o imposto dela na NFS-e. A venda mista tem duas notas
 * e um imposto previsto so (`tax_amount_cents` e da venda, e nao de cada
 * parte): a primeira nota ja o traz inteiro.
 *
 * Fragmentos aninhados do postgres.js, e nao texto interpolado. Os dois esperam
 * a venda com o alias `s`.
 */
const nfceVale = (tx: TransactionSql, ambiente: AmbienteFiscal) =>
  tx`n.environment IN ('producao', ${ambiente}) AND n.status IN ('authorized', 'contingency')`

const nfseVale = (tx: TransactionSql, ambiente: AmbienteFiscal) =>
  tx`n.environment IN ('producao', ${ambiente}) AND n.status = 'authorized'`

export const impostoComNota = (tx: TransactionSql, ambiente: AmbienteFiscal) =>
  tx`(CASE WHEN EXISTS (
        SELECT 1 FROM invoices n WHERE n.sale_id = s.id AND ${nfceVale(tx, ambiente)}
      ) OR EXISTS (
        SELECT 1 FROM service_invoices n WHERE n.sale_id = s.id AND ${nfseVale(tx, ambiente)}
      ) THEN s.tax_amount_cents ELSE 0 END)`

/** O liquido da venda com o imposto so quando ha nota: o gravado devolve o
    imposto previsto e tira o que de fato vale. */
export const liquidoComNota = (tx: TransactionSql, ambiente: AmbienteFiscal) =>
  tx`(s.net_amount_cents + s.tax_amount_cents - ${impostoComNota(tx, ambiente)})`

/**
 * A mesma regra para SOMAR muitas vendas — NR-297, NR-314.
 *
 * As expressoes de cima perguntam pela nota venda por venda, e a soma de um ano
 * as repetia em cada parcela da conta: uma loja com 100 mil vendas fazia
 * oitocentas mil perguntas. Aqui cada venda do recorte pergunta UMA vez, e so se
 * tem imposto a abater.
 *
 * ## Por que `EXISTS`, e nao juntar o recorte com as notas
 *
 * Juntar era mais rapido com a estimativa certa e desastroso com a errada: achando
 * que eram poucas linhas, o banco comparava cada venda com cada nota (bilhoes de
 * comparacoes, minutos). O `EXISTS` ou vai ao indice por venda, ou le as notas
 * uma vez para a memoria. Nos dois casos o tempo cresce junto com as vendas, e
 * nao com o quadrado delas.
 *
 * Entra depois de uma CTE `recorte`, que tem de trazer `id`, `net_amount_cents` e
 * `tax_amount_cents`, e cria a CTE `vendas` com `imposto_cents` e
 * `liquido_cents` a mais. `MATERIALIZED` para a pergunta nao se repetir em cada
 * coluna que a usa.
 */
export const vendasComImposto = (tx: TransactionSql, ambiente: AmbienteFiscal) =>
  tx`
    com_nota AS MATERIALIZED (
      SELECT s.*,
             s.tax_amount_cents <> 0 AND (
               EXISTS (
                 SELECT 1 FROM invoices n WHERE n.sale_id = s.id AND ${nfceVale(tx, ambiente)}
               ) OR EXISTS (
                 SELECT 1 FROM service_invoices n
                 WHERE n.sale_id = s.id AND ${nfseVale(tx, ambiente)}
               )
             ) AS tem_nota
      FROM recorte s
    ),
    vendas AS (
      SELECT v.*,
             CASE WHEN v.tem_nota THEN v.tax_amount_cents ELSE 0 END AS imposto_cents,
             v.net_amount_cents
               + CASE WHEN v.tem_nota THEN 0 ELSE v.tax_amount_cents END AS liquido_cents
      FROM com_nota v
    )`

/**
 * Um valor da venda sem a parte devolvida, na mesma proporcao do bruto. Serve ao
 * liquido, ao desconto e ao imposto, e vale na lista e nos relatorios: e o que
 * faz o topo do historico, o painel e o faturamento fecharem. Bruto zero nao
 * divide: devolve o valor inteiro. Espera a venda com o alias `v`.
 */
export const semDevolucao = (tx: TransactionSql, valor: ReturnType<TransactionSql>) =>
  tx`(${valor} - COALESCE(ROUND(${valor} * v.returned_amount_cents::numeric / NULLIF(v.gross_amount_cents, 0)), 0))`

/**
 * Quanto do que o cliente pagou ja voltou para ele — TRI-096. `returned_amount_cents` soma
 * preco cheio, antes do desconto da venda; a devolucao entrega esta parte, e a conta tem de
 * ser a de `calculateRefundedAmount`, em `domain`. Espera a venda com o alias `v`.
 */
export const devolvidoEmDinheiro = (tx: TransactionSql) =>
  tx`COALESCE(ROUND((v.gross_amount_cents - v.discount_cents) * v.returned_amount_cents::numeric
                    / NULLIF(v.gross_amount_cents, 0)), 0)`

/** O desconto do que ficou com o cliente: com ele, bruto menos desconto e o que a loja tem. */
export const descontoDoQueFicou = (tx: TransactionSql) =>
  tx`(v.discount_cents - (v.returned_amount_cents - ${devolvidoEmDinheiro(tx)}))`

/**
 * As vendas do periodo que contam, com o imposto que vale em cada uma: a CTE
 * `vendas` do faturamento, do ranking de clientes e do DRE. A cancelada nao
 * aconteceu e a devolvida inteira voltou.
 */
export const vendasDoPeriodo = (
  tx: TransactionSql,
  ambiente: AmbienteFiscal,
  timeZone: string,
  from: string,
  to: string,
) => tx`
    recorte AS MATERIALIZED (
      SELECT s.id, s.customer_id, s.created_at, s.gross_amount_cents, s.returned_amount_cents,
             s.discount_cents, s.tax_amount_cents, s.card_fee_amount_cents,
             s.cost_amount_cents, s.net_amount_cents
      FROM sales s
      WHERE s.status NOT IN ('cancelled', 'returned')
        AND s.created_at >= (${from}::date)::timestamp AT TIME ZONE ${timeZone}
        AND s.created_at <  (${to}::date + 1)::timestamp AT TIME ZONE ${timeZone}
    ),
    ${vendasComImposto(tx, ambiente)}`
