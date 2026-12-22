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
export const impostoComNota = (tx: TransactionSql, ambiente: AmbienteFiscal) =>
  tx`(CASE WHEN EXISTS (
        SELECT 1 FROM invoices nf_imposto
        WHERE nf_imposto.sale_id = s.id
          AND nf_imposto.environment IN ('producao', ${ambiente})
          AND nf_imposto.status IN ('authorized', 'contingency')
      ) OR EXISTS (
        SELECT 1 FROM service_invoices nfs_imposto
        WHERE nfs_imposto.sale_id = s.id
          AND nfs_imposto.environment IN ('producao', ${ambiente})
          AND nfs_imposto.status = 'authorized'
      ) THEN s.tax_amount_cents ELSE 0 END)`

/** O liquido da venda com o imposto so quando ha nota: o gravado devolve o
    imposto previsto e tira o que de fato vale. */
export const liquidoComNota = (tx: TransactionSql, ambiente: AmbienteFiscal) =>
  tx`(s.net_amount_cents + s.tax_amount_cents - ${impostoComNota(tx, ambiente)})`
