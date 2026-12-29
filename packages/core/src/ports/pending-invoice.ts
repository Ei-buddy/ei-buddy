/**
 * A nota pedida e ainda sem resposta, vista por quem estorna — TRI-038.
 *
 * Lida com a venda travada e a linha da nota tambem: enquanto o estorno decide,
 * nenhum envio comeca.
 */

/**
 * Sem resposta do provedor por este tempo desde o ultimo envio, o estorno e
 * liberado. O prazo de cancelar a nota (30 min) ja passou ha muito, e a loja nao
 * pode ficar presa a um provedor que nao volta. A nota continua sendo consultada, e
 * se aparecer autorizada o time e avisado.
 */
export const ESPERA_MAXIMA_DO_PROVEDOR_MS = 24 * 60 * 60_000

export type PendingInvoice = {
  readonly kind: 'nfce' | 'nfse'
  /** Nulo = nunca enviada: certeza de que nada saiu. */
  readonly lastSentAt: string | null
  /** Passou de `ESPERA_MAXIMA_DO_PROVEDOR_MS`, pelo relogio do banco. */
  readonly isAbandoned: boolean
}

export type PendingInvoiceWriter = {
  /**
   * Retira os pedidos de nota desta venda, na transacao do estorno. O que nunca foi
   * enviado termina como nao enviado; o que ja foi deixa de ser enviado de novo.
   */
  withdrawInvoices(saleId: string): Promise<void>
}
