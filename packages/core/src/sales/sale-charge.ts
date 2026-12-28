import type { CreateSaleInput } from '@na-regua/contracts'
import {
  applyDiscount,
  calculateChange,
  type DiscountPolicy,
  DomainError,
  type PaymentInput,
} from '@na-regua/domain'
import { Money } from '@na-regua/money'
import { AppError } from '../app-error.js'

export type SaleCharge = {
  readonly gross: Money
  readonly discount: Money
  /** O que o cliente paga: o bruto menos o desconto. */
  readonly charged: Money
  /** So o dinheiro da troco — RF-035. */
  readonly change: Money
  /** Como foram informados, ainda com o troco dentro. */
  readonly payments: readonly PaymentInput[]
}

/**
 * Quanto o cliente paga e quanto leva de troco — RF-031, RF-035, TRI-097.
 *
 * E a conta que `registerSale` grava e que o Buddy mostra antes do aceite. Uma so, para a
 * pessoa nao confirmar um valor e o sistema gravar outro. Sem alcada, a proposta aceita
 * qualquer desconto ate o total: quem recusa pelo papel e `registerSale`.
 */
export function calculateSaleCharge(
  input: Pick<CreateSaleInput, 'items' | 'payments' | 'discountCents'>,
  discountPolicy: DiscountPolicy = { maxDiscountRate: 100 },
): SaleCharge {
  const gross = Money.sum(
    input.items.map((i) => Money.fromCents(i.unitPriceCents).multiply(i.quantity)),
  )
  const payments: PaymentInput[] = input.payments.map((p) => ({
    method: p.method,
    amount: Money.fromCents(p.amountCents),
    ...(p.installments === undefined ? {} : { installments: p.installments }),
    ...(p.brand === undefined ? {} : { brand: p.brand }),
  }))

  return comErroDeDominio(() => {
    const discount = discountOf(gross, input.discountCents ?? 0, discountPolicy)
    const charged = gross.subtract(discount)
    return { gross, discount, charged, change: calculateChange(charged, payments), payments }
  })
}

/* Desconto dentro da alcada do papel de quem vende — RF-031. `applyDiscount` recusa o que
   passa do teto (staff: 10%) e o que passa da propria venda. */
function discountOf(gross: Money, discountCents: number, policy: DiscountPolicy): Money {
  if (discountCents === 0) return Money.zero()
  const discount = { kind: 'amount', amount: Money.fromCents(discountCents) } as const
  return applyDiscount(gross, discount, policy).discountAmount
}

/**
 * Traduz `DomainError` em `AppError` de validacao.
 *
 * `domain` fala em codigo (`PAYMENT_TOTAL_MISMATCH`), que a api usa para
 * escolher o status HTTP. Deixar a excecao de `domain` subir crua faria o
 * handler de erro tratar regra de negocio como falha inesperada — e responder
 * 500 para "faltam R$ 10 para fechar a venda".
 */
export function comErroDeDominio<T>(calcular: () => T): T {
  try {
    return calcular()
  } catch (erro) {
    if (erro instanceof DomainError) {
      /* A mensagem de `domain` ja e para o usuario: "Faltam R$ 10 para fechar
         a venda". O codigo fica no `cause` para o log correlacionar. */
      throw AppError.validation(erro.message)
    }
    throw erro
  }
}
