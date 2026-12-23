import type { CreateSaleInput } from '@na-regua/contracts'
import { Money } from '@na-regua/money'
import { AppError } from '../app-error.js'
import type { RegisteredSale, RegisteredSaleContent } from '../ports/sale-writers.js'

/**
 * O reenvio e a MESMA venda que ja esta gravada? — TRI-017, RF-036.
 *
 * A chave identifica a tentativa, e nao o conteudo: a resposta se perdia, a pessoa
 * mudava o carrinho e a chave antiga devolvia a venda de antes como se fosse a
 * nova. O que mudou sumia sem aviso.
 *
 * Compara com a venda LIDA DO BANCO, e nao com um resumo gravado ao lado: assim
 * vale para qualquer venda, inclusive as de antes desta regra.
 *
 * Entra tudo o que a pessoa informa e a venda grava: cliente, itens, precos,
 * descontos, pagamentos, troco, observacao e orcamento. Fica de fora o que o
 * servidor decide (custo, imposto, tarifa), que muda com o cadastro entre uma
 * tentativa e outra, e quem envia.
 */
export function assertSameSale(
  sale: RegisteredSale,
  stored: RegisteredSaleContent,
  input: CreateSaleInput,
): void {
  const hasSameFacts = fingerprint(factsOf(input)) === fingerprint(storedFacts(sale, stored))
  if (hasSameFacts && isSameQuote(input, stored)) return

  const wanted = quantityByProduct(input.items)
  const registered = quantityByProduct(stored.items)
  const extraItems = [...registered].flatMap(([productId, quantity]) => {
    const extra = quantity - (wanted.get(productId) ?? 0)
    const item = stored.items.find((i) => i.productId === productId)
    return extra > 0 && item ? [{ productId, description: item.description, quantity: extra }] : []
  })
  const missingItems = [...wanted].flatMap(([productId, quantity]) => {
    const missing = quantity - (registered.get(productId) ?? 0)
    return missing > 0 ? [{ productId, quantity: missing }] : []
  })
  const totalCents = sale.grossAmountCents - sale.discountCents

  /* Aplicativo de antes desta regra mostra so a mensagem, e guarda a chave ate
     ser reaberto: por isso ela diz como sair. */
  throw AppError.conflict(
    `A venda nº ${sale.number} já tinha sido gravada, no total de ` +
      `${Money.fromCents(totalCents).format()}. O que mudou depois não foi gravado. Confira a ` +
      'venda em Vendas e faça uma venda nova só com o que faltou. Se esta tela não deixar, ' +
      'feche e abra o aplicativo.',
    [],
    {
      reason: 'sale_already_registered',
      sale: { id: sale.id, number: sale.number, totalCents },
      registeredItems: stored.items.map(({ productId, description, quantity }) => ({
        productId,
        description,
        quantity,
      })),
      missingItems,
      extraItems,
    },
  )
}

type SaleFacts = {
  readonly customerId: string | null | undefined
  readonly notes: string | null | undefined
  readonly discountCents: number
  readonly changeCents: number
  readonly items: readonly {
    readonly productId: string | null
    readonly quantity: number
    readonly unitPriceCents: number
    readonly discountCents?: number | undefined
  }[]
  /** Ja sem o troco, como a venda grava. */
  readonly payments: readonly {
    readonly method: string
    readonly amountCents: number
    readonly installments?: number | null | undefined
    readonly brand?: string | null | undefined
  }[]
}

function factsOf(input: CreateSaleInput): SaleFacts {
  const discountCents = input.discountCents ?? 0
  const gross = input.items.reduce((sum, i) => sum + i.unitPriceCents * i.quantity, 0)
  const paid = input.payments.reduce((sum, p) => sum + p.amountCents, 0)
  const changeCents = paid - (gross - discountCents)

  return {
    customerId: input.customerId,
    notes: input.notes,
    items: input.items,
    discountCents,
    changeCents,
    payments: [...input.payments, { method: 'cash', amountCents: -changeCents }],
  }
}

const storedFacts = (sale: RegisteredSale, stored: RegisteredSaleContent): SaleFacts => ({
  ...stored,
  discountCents: sale.discountCents,
  changeCents: sale.changeCents,
})

/** A mesma venda escrita de outro jeito (outra ordem, opcional ausente) da o mesmo texto. */
function fingerprint(facts: SaleFacts): string {
  return JSON.stringify([
    facts.customerId?.toLowerCase() ?? null,
    facts.notes?.trim() || null,
    facts.discountCents,
    facts.changeCents,
    summed(facts.items, (i) => [[i.productId, i.unitPriceCents, i.discountCents ?? 0], i.quantity]),
    summed(facts.payments, (p) => [
      [p.method, p.installments ?? 1, p.brand ?? null],
      p.amountCents,
    ]),
  ])
}

/** Junta as linhas iguais, para "cafe 1 + cafe 1" valer o mesmo que "cafe 2". */
function summed<T>(
  rows: readonly T[],
  read: (row: T) => readonly [key: unknown, amount: number],
): readonly (readonly [string, number])[] {
  const totals = new Map<string, number>()
  for (const row of rows) {
    const [key, amount] = read(row)
    const text = JSON.stringify(key)
    totals.set(text, (totals.get(text) ?? 0) + amount)
  }
  return [...totals].filter(([, total]) => total !== 0).sort(([a], [b]) => (a < b ? -1 : 1))
}

/* Tela antiga vende sem dizer o orcamento, e o marca depois: sem ele no pedido,
   nao ha o que comparar. */
const isSameQuote = (input: CreateSaleInput, stored: RegisteredSaleContent): boolean =>
  input.quoteId === undefined || input.quoteId.toLowerCase() === stored.quoteId

function quantityByProduct(
  items: readonly { readonly productId: string | null; readonly quantity: number }[],
): Map<string, number> {
  const totals = new Map<string, number>()
  for (const { productId, quantity } of items) {
    if (productId !== null) totals.set(productId, (totals.get(productId) ?? 0) + quantity)
  }
  return totals
}
