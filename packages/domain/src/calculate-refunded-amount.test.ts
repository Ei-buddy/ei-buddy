import { Money } from '@na-regua/money'
import { describe, expect, it } from 'vitest'
import { calculateRefundedAmount } from './calculate-refunded-amount.js'

const refunded = (gross: number, discount: number, returned: number) =>
  Number(
    calculateRefundedAmount(
      { grossAmount: Money.fromCents(gross), discount: Money.fromCents(discount) },
      Money.fromCents(returned),
    ).cents,
  )

describe('quanto voltou para o cliente — TRI-096', () => {
  it.each([
    ['sem desconto, volta o preco cheio', 10_000, 0, 5_000, 5_000],
    ['com desconto, volta a parte do que foi pago', 10_000, 1_000, 5_000, 4_500],
    ['tudo devolvido, volta tudo o que foi pago', 10_000, 1_000, 10_000, 9_000],
    ['nada devolvido', 10_000, 1_000, 0, 0],
    ['meio centavo sobe, como no Postgres', 1_000, 1, 500, 500],
    ['venda de valor zero nao divide', 0, 0, 0, 0],
  ])('%s', (_name, gross, discount, returned, expected) => {
    expect(refunded(gross, discount, returned)).toBe(expected)
  })

  /* O exato e 45.000.000.000,4999...: em ponto flutuante viraria meio, e subiria. */
  it('valor alto nao perde centavo', () => {
    expect(refunded(90_000_000_001, 1, 45_000_000_001)).toBe(45_000_000_000)
  })
})
