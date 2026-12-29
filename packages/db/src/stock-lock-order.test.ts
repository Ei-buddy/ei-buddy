import { randomUUID } from 'node:crypto'
import { cancelPurchase, registerPurchase, registerSale } from '@na-regua/core'
import type { ExecutionContext } from '@na-regua/core'
import postgres, { type Sql } from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { migrate } from './migrate.js'
import { createPurchaseUnitOfWork } from './purchase-repository.js'
import { createSaleUnitOfWork } from './sale-unit-of-work.js'
import { cnpjDeTeste, conectarComoAplicacao, type ConexaoDeAplicacao } from './test-support.js'
import { withTenant } from './tenant.js'

/**
 * Quem mexe em varios produtos os trava por `id` — TRI-090.
 *
 * Na ordem do pedido, duas operacoes com os mesmos produtos ao contrario esperavam uma pela
 * outra, e o Postgres derrubava uma delas. Muitos produtos para as duas se cruzarem no meio.
 */

const DATABASE_URL = process.env.DATABASE_URL
const MIGRATION_URL = process.env.DATABASE_MIGRATION_URL ?? DATABASE_URL
const PRODUCTS = 40
const STOCK = 100

describe.skipIf(!DATABASE_URL)('ordem das travas de estoque — TRI-090', () => {
  let admin: Sql
  let sql: Sql
  let aplicacao: ConexaoDeAplicacao
  let companyId: string
  let userId: string
  let products: string[]

  const ctx = (): ExecutionContext => ({
    companyId,
    userId,
    role: 'owner',
    channel: 'app',
    requestId: 'req-teste',
    now: new Date(),
  })

  const sell = (ids: readonly string[]) =>
    registerSale(
      {
        unitOfWork: createSaleUnitOfWork(sql),
        settings: {
          forSale: async () => ({
            taxRules: { regime: 'simples_nacional', defaultRate: 6 },
            cardFees: { rates: [], settlementDays: 30 },
            discountPolicy: { maxDiscountRate: 10 },
          }),
        },
      },
      ctx(),
      {
        items: ids.map((productId) => ({ productId, quantity: 1, unitPriceCents: 100 })),
        payments: [{ method: 'cash', amountCents: ids.length * 100 }],
      },
    )

  const purchases = () => ({
    uow: createPurchaseUnitOfWork(sql),
    ids: { next: () => randomUUID() },
  })
  const buy = (ids: readonly string[]) =>
    registerPurchase(purchases(), ctx(), {
      supplier: 'Distribuidora',
      items: ids.map((productId) => ({ productId, quantity: 1, unitCostCents: 50 })),
      dueDate: '2027-01-10',
      installments: 1,
    })

  const stocks = async () => {
    const rows = await withTenant(
      sql,
      companyId,
      (tx) => tx<{ stock: number }[]>`SELECT DISTINCT stock FROM products`,
    )
    return rows.map((row) => row.stock)
  }

  beforeAll(async () => {
    await migrate(MIGRATION_URL!)
    admin = postgres(DATABASE_URL!, { max: 4, onnotice: () => {} })
    aplicacao = await conectarComoAplicacao(admin, DATABASE_URL!)
    sql = aplicacao.sql
  }, 60_000)

  beforeEach(async () => {
    companyId = randomUUID()
    userId = randomUUID()
    products = Array.from({ length: PRODUCTS }, () => randomUUID())
    const cnpj = cnpjDeTeste('4')
    await withTenant(sql, companyId, async (tx) => {
      await tx`
        INSERT INTO companies (id, legal_name, cnpj, email, phone)
        VALUES (${companyId}, 'Loja Travas', ${cnpj}, ${`t@${cnpj}.local`}, '41999990000')
      `
      await tx`INSERT INTO users (id, name, email) VALUES (${userId}, 'Dono', ${`d${userId}@local`})`
      await tx`
        INSERT INTO company_users (company_id, user_id, role)
        VALUES (${companyId}, ${userId}, 'owner')
      `
      await tx`
        INSERT INTO products ${tx(
          products.map((id, i) => ({
            id,
            company_id: companyId,
            description: `Produto ${i}`,
            internal_code: `P-${i}`,
            unit_of_measure: 'un',
            sale_price_cents: 100,
            cost_price_cents: 50,
            stock: STOCK,
          })),
        )}
      `
    })
  })

  afterAll(async () => {
    await aplicacao?.encerrar()
    await admin?.end({ timeout: 5 })
  })

  it('duas entradas de mercadoria com os produtos ao contrario entram as duas', async () => {
    await Promise.all([buy(products), buy(products.toReversed())])

    expect(await stocks()).toEqual([STOCK + 2])
  })

  it('duas vendas com os produtos ao contrario entram as duas', async () => {
    await Promise.all([sell(products), sell(products.toReversed())])

    expect(await stocks()).toEqual([STOCK - 2])
  })

  it('venda, entrada e estorno de entrada ao mesmo tempo dao certo', async () => {
    const undone = await buy(products.toReversed())

    await Promise.all([
      sell(products),
      buy(products.toReversed()),
      cancelPurchase(purchases(), ctx(), undone.id, { reason: 'Nota errada' }),
      sell(products.toReversed()),
    ])

    expect(await stocks()).toEqual([STOCK - 1])
  })
})
