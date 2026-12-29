import type { Money } from '@na-regua/money'
import { proportionalAmount } from './proportional-amount.js'

/**
 * Quanto do que o cliente PAGOU ja voltou para ele — RF-044, TRI-096.
 *
 * O bruto devolvido soma preco cheio, e o cliente pagou com o desconto da venda. Devolver
 * o bruto entregaria mais do que entrou.
 *
 * E acumulado de proposito: uma devolucao vale a diferenca entre o depois e o antes, e
 * assim o centavo do arredondamento fecha em qualquer numero delas. O SQL dos relatorios
 * faz a mesma conta (`devolvidoEmDinheiro`, em `db`).
 */
export function calculateRefundedAmount(
  sale: { readonly grossAmount: Money; readonly discount: Money },
  returnedGross: Money,
): Money {
  const charged = sale.grossAmount.subtract(sale.discount)
  return proportionalAmount(charged, returnedGross, sale.grossAmount)
}
