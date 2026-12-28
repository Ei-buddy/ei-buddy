import { calculateRefundedAmount } from '@na-regua/domain'
import { Money } from '@na-regua/money'

/** O que a venda guarda e a conta da devolucao precisa. */
export type SaleAmounts = {
  readonly grossAmountCents: number
  readonly discountCents: number
}

export const chargedCents = (sale: SaleAmounts): number =>
  sale.grossAmountCents - sale.discountCents

/** `calculateRefundedAmount` em centavos: a devolucao, o historico e as notas usam esta. */
export const refundedCents = (sale: SaleAmounts, returnedGrossCents: number): number =>
  Number(
    calculateRefundedAmount(
      {
        grossAmount: Money.fromCents(sale.grossAmountCents),
        discount: Money.fromCents(sale.discountCents),
      },
      Money.fromCents(returnedGrossCents),
    ).cents,
  )
