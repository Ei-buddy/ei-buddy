import { Money } from '@na-regua/money'

/**
 * `amount * part / whole`, arredondado ao centavo mais proximo, com meio centavo para
 * cima: o mesmo que `ROUND` faz no Postgres. Todo zero, ou parte igual ao todo, devolve
 * o valor intacto.
 */
export function proportionalAmount(amount: Money, part: Money, whole: Money): Money {
  if (whole.isZero() || part.equals(whole)) return amount
  return Money.fromCents((amount.cents * part.cents * 2n + whole.cents) / (whole.cents * 2n))
}
