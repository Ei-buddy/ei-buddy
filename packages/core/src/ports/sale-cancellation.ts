import type { CompanyId, UserId } from '../context.js'
import type { TransactionalAuditTrail } from './audit-trail.js'
import type { PendingInvoice, PendingInvoiceWriter } from './pending-invoice.js'

/**
 * Portas do cancelamento de venda — RF-043, US-021.
 *
 * Porta SEPARADA da escrita da venda (`sale-writers.ts`), e nao mais metodos
 * dentro de `SaleTransaction`: aquele escopo existe para GRAVAR uma venda, e
 * quem cancela nao grava nenhuma. Junta-las obrigaria todo implementador de
 * venda a saber estornar, e o teste de venda a montar um mundo que ele nao
 * usa.
 *
 * A fronteira de transacao continua sendo o caso de uso
 * ([principio 6](../../../../docs/arquitetura/principios.md)): estoque,
 * recebivel, carteira e status voltam juntos ou nao voltam.
 */

/**
 * O estado da venda que decide se o cancelamento pode correr.
 *
 * Os tres ultimos campos existem para o caso de uso RECUSAR, e nao para ele
 * calcular: sao as tres perguntas que a US-021 faz antes de estornar qualquer
 * coisa.
 */
export type SaleToCancel = {
  readonly id: string
  readonly status: 'open' | 'settled' | 'cancelled' | 'returned'
  readonly customerId: string | null
  /** O que volta para a prateleira. */
  readonly items: readonly { readonly productId: string; readonly quantity: number }[]
  /**
   * NFC-e ou NFS-e valendo, no ambiente em uso. Trava o cancelamento aqui: a
   * nota e cancelada ANTES (RF-050), e estornar com ela de pe deixaria o
   * documento valido e o estoque de volta na loja. A nota rejeitada nao conta —
   * nao ha documento para cancelar.
   */
  readonly hasIssuedInvoice: boolean
  /** As notas pedidas e ainda sem resposta — TRI-038. */
  readonly pendingInvoices: readonly PendingInvoice[]
  /**
   * Quanto ja foi baixado dos recebiveis desta venda.
   *
   * Maior que zero trava: dinheiro que ja entrou no caixa nao pode sumir por
   * um cancelamento em cascata. Quem quer desfazer estorna a baixa primeiro,
   * de propria conta.
   */
  readonly settledCents: number
  /** Parte paga em carteira (fiado), para devolver ao saldo do cliente. */
  readonly walletCents: number
}

export type SaleCancellationTransaction = TransactionalAuditTrail &
  PendingInvoiceWriter & {
    /**
     * A venda e os recebiveis dela, TRAVADOS ate o fim da transacao — TRI-034. Sem a
     * trava, a baixa entra entre a conferencia e a escrita.
     */
    findSale(saleId: string): Promise<SaleToCancel | undefined>

    /**
     * Devolve os itens ao estoque, como movimento `sale_cancelled`.
     *
     * Movimento, e nao UPDATE no saldo: a trilha de estoque e somente-insercao
     * (RF-123), e um saldo que muda sem linha e exatamente o que ela existe para
     * impedir.
     */
    restoreStock(
      itens: readonly { readonly productId: string; readonly quantity: number }[],
      origem: { readonly saleId: string; readonly createdBy: UserId; readonly createdAt: Date },
    ): Promise<void>

    /** Cancela os recebiveis abertos da venda. Nenhum tem baixa — o caso de uso ja conferiu. */
    cancelReceivables(saleId: string): Promise<void>

    /** Devolve ao cliente o que foi lancado em carteira por esta venda. */
    decreaseWalletBalance(customerId: string, amountCents: number): Promise<void>

    /** Marca a venda como cancelada. Cancela, nunca apaga — RNF-040. */
    markCancelled(
      saleId: string,
      dados: { readonly reason: string; readonly by: UserId; readonly at: Date },
    ): Promise<void>
  }

export type SaleCancellationUnitOfWork = {
  transaction<T>(
    companyId: CompanyId,
    fn: (tx: SaleCancellationTransaction) => Promise<T>,
  ): Promise<T>
}
