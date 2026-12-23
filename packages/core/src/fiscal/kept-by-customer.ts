import { AppError } from '../app-error.js'
import { chargedCents, refundedCents } from '../sales/refunded-cents.js'

/**
 * O que ficou com o cliente depois das devolucoes — RF-044, TRI-094.
 *
 * As duas notas partem daqui. O total delas e o cobrado menos o que voltou para o cliente,
 * pela MESMA conta da devolucao (`refundedCents`), e o desconto e o que falta para os itens
 * que ficaram somarem isso. Ratear o desconto a parte erraria o centavo.
 */

export type SoldLine = {
  readonly quantity: number
  readonly returnedQuantity: number
  readonly unitPriceCents: number
}

export type KeptByCustomer<L extends SoldLine> = {
  /** So as linhas que sobraram, com a quantidade que ficou. */
  readonly items: readonly L[]
  readonly grossCents: number
  /** O desconto que as notas desta venda dividem entre si. */
  readonly discountCents: number
}

export function keptByCustomer<L extends SoldLine>(sale: {
  readonly items: readonly L[]
  readonly discountCents: number
  readonly returnedAmountCents: number
}): KeptByCustomer<L> {
  const items = sale.items
    .filter((i) => i.quantity > i.returnedQuantity)
    .map((i) => ({ ...i, quantity: i.quantity - i.returnedQuantity }))
  const amounts = { grossAmountCents: grossOf(sale.items), discountCents: sale.discountCents }
  const totalCents = chargedCents(amounts) - refundedCents(amounts, sale.returnedAmountCents)
  const grossCents = grossOf(items)
  const discountCents = grossCents - totalCents

  /* So com desconto por item, que a devolucao abate e o total da venda nao: a loja ficou
     com mais do que vale o que restou, e nao ha nota que diga isso. */
  if (items.length > 0 && discountCents < 0) {
    throw AppError.conflict(
      'O valor devolvido desta venda não fecha com o preço dos itens que ficaram, e a nota ' +
        'sairia errada. Estorne a venda e registre de novo só o que ficou com o cliente.',
    )
  }
  return { items, grossCents, discountCents }
}

export const grossOf = (
  items: readonly { readonly quantity: number; readonly unitPriceCents: number }[],
): number => items.reduce((sum, i) => sum + i.unitPriceCents * i.quantity, 0)
