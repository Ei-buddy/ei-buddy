import { getSale } from '@na-regua/core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createChartOfAccountsRepository } from './chart-of-accounts-repository.js'
import { createSaleHistoryRepository } from './sale-history-repository.js'
import { openTestStore, pay, type TestStore } from './test-store.js'

/**
 * A devolucao de venda com desconto no total — TRI-096, NR-426.
 *
 * O cliente recebe de volta a parte do que PAGOU, e nao do preco cheio. O que se prova no
 * banco e o dinheiro: quanto sobra nos recebiveis e na carteira, e se o DRE e o historico
 * contam a mesma historia que o caixa.
 */

const DATABASE_URL = process.env.DATABASE_URL
const MIGRATION_URL = process.env.DATABASE_MIGRATION_URL ?? DATABASE_URL
const TIME_ZONE = 'America/Sao_Paulo'

describe.skipIf(!DATABASE_URL)('devolucao de venda com desconto — TRI-096', () => {
  let store: TestStore

  beforeAll(async () => {
    store = await openTestStore(DATABASE_URL!, MIGRATION_URL!, '3')
  }, 60_000)

  afterAll(() => store?.close())

  /** Quanto da venda ainda e da loja: recebido, ou a receber. */
  const keptByStore = async (saleId: string): Promise<number> => {
    const [row] = await store.inTenant(
      (tx) => tx<{ cents: string }[]>`
        SELECT COALESCE(SUM(amount_cents), 0) AS cents
          FROM receivables WHERE sale_id = ${saleId} AND status <> 'cancelled'
      `,
    )
    return Number(row!.cents)
  }

  const walletBalance = async (): Promise<number> => {
    const [row] = await store.inTenant(
      (tx) => tx<{ cents: string }[]>`
        SELECT wallet_balance_cents AS cents FROM customers WHERE id = ${store.customerId}
      `,
    )
    return Number(row!.cents)
  }

  const history = () => createSaleHistoryRepository(store.sql, TIME_ZONE, 'homologacao')

  /** Uma devolucao de antes da correcao: devolveu o preco cheio, sem o desconto. */
  const returnedByOldRule = (saleId: string, cents: number, quantity: number) =>
    store.inTenant(async (tx) => {
      await tx`
        UPDATE receivables SET amount_cents = amount_cents - ${cents},
               net_amount_cents = amount_cents - ${cents},
               settled_amount_cents = amount_cents - ${cents}
         WHERE sale_id = ${saleId}
      `
      await tx`UPDATE sale_items SET returned_quantity = ${quantity} WHERE sale_id = ${saleId}`
      await tx`UPDATE sales SET returned_amount_cents = ${cents} WHERE id = ${saleId}`
    })

  describe('2 x R$ 50,00 com R$ 10,00 de desconto: volta R$ 45,00 e depois R$ 45,00', () => {
    it.each([
      ['dinheiro', pay('cash', 9_000), 'paidBackCents'],
      ['cartao em 3 vezes', pay('credit', 9_000, 3), 'uncollectedCents'],
      ['fiado', pay('wallet', 9_000), 'uncollectedCents'],
    ] as const)('%s', async (_name, payment, from) => {
      const before = await walletBalance()
      const { saleId } = await store.sell([['coffee', 2, 5_000]], 1_000, [payment])

      const first = await store.giveBack(saleId, [['coffee', 1]])
      expect(first).toMatchObject({ refundCents: 4_500, [from]: 4_500 })
      expect(await keptByStore(saleId)).toBe(4_500)

      const second = await store.giveBack(saleId, [['coffee', 1]])
      expect(second).toMatchObject({ refundCents: 4_500, [from]: 4_500, status: 'returned' })
      expect(await keptByStore(saleId)).toBe(0)
      expect(await walletBalance()).toBe(before)
    })
  })

  it('em qualquer numero de devolucoes, a soma e o que foi pago', async () => {
    const { saleId, charged } = await store.sell(
      [
        ['coffee', 7, 1_433],
        ['cookie', 3, 99],
      ],
      457,
    )
    let refunded = 0
    for (let i = 0; i < 7; i += 1) {
      refunded += (await store.giveBack(saleId, [['coffee', 1]])).refundCents
    }
    refunded += (await store.giveBack(saleId, [['cookie', 3]])).refundCents
    expect(refunded).toBe(charged)
  })

  it('o bruto devolvido continua bruto, e a venda diz quanto o cliente recebeu', async () => {
    const { saleId } = await store.sell([['coffee', 2, 5_000]], 1_000)
    await store.giveBack(saleId, [['coffee', 1]])
    expect(await getSale({ history: history() }, store.context(), saleId)).toMatchObject({
      returnedAmountCents: 5_000,
      refundedAmountCents: 4_500,
    })
  })

  describe('venda que ja teve devolucao pela regra antiga', () => {
    it('a segunda devolucao entrega so o que resta da venda', async () => {
      const { saleId } = await store.sell([['coffee', 2, 5_000]], 1_000)
      await returnedByOldRule(saleId, 5_000, 1)

      const second = await store.giveBack(saleId, [['coffee', 1]])
      expect(second).toMatchObject({ refundCents: 4_000, paidBackCents: 4_000 })
      expect(await keptByStore(saleId)).toBe(0)
    })

    it('com itens ainda por devolver, ja acerta o que saiu a mais', async () => {
      const { saleId } = await store.sell([['coffee', 3, 5_000]], 1_500)
      await returnedByOldRule(saleId, 5_000, 1)

      const second = await store.giveBack(saleId, [['coffee', 1]])
      expect(second.refundCents).toBe(4_000)
      expect(await keptByStore(saleId)).toBe(4_500)
    })
  })

  /* R$ 9,99 pagos por dois itens de R$ 5,00: a metade e R$ 4,995. */
  it('no meio centavo, caixa, historico e DRE dizem o mesmo', async () => {
    const day = '2027-05-10'
    const { saleId } = await store.sell([['coffee', 2, 500]], 1)
    const { refundCents } = await store.giveBack(saleId, [['coffee', 1]])
    await store.inTenant(
      (tx) => tx`UPDATE sales SET created_at = ${`${day}T12:00:00-03:00`} WHERE id = ${saleId}`,
    )
    expect(refundCents).toBe(500)
    expect(await keptByStore(saleId)).toBe(499)

    const { resumo } = await history().list(store.companyId, {
      from: day,
      to: day,
      offset: 0,
      limite: 10,
    })
    expect(resumo).toMatchObject({ netCents: 499 })
    expect(resumo.grossCents - resumo.discountCents).toBe(499)

    const totals = await createChartOfAccountsRepository(
      store.sql,
      TIME_ZONE,
      'homologacao',
    ).totalsBetween(store.companyId, day, day)
    const of = (name: string) => totals.find((t) => t.accountName === name)?.amountCents ?? 0
    expect(of('vendas') - of('descontos') - of('devolucoes')).toBe(499)
  })
})
