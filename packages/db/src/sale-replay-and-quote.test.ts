import { randomUUID } from 'node:crypto'
import type { CreateSaleInput } from '@na-regua/contracts'
import { cancelSale, convertQuote, registerSale } from '@na-regua/core'
import type { ExecutionContext } from '@na-regua/core'
import postgres, { type Sql } from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createAuditTrail } from './audit-repository.js'
import { migrate } from './migrate.js'
import { createQuoteRepository } from './quote-repository.js'
import { createSaleCancellationUnitOfWork } from './sale-cancellation.js'
import { createSaleUnitOfWork } from './sale-unit-of-work.js'
import {
  cnpjDeTeste,
  conectarComoAplicacao,
  type ConexaoDeAplicacao,
  withoutInvoices,
} from './test-support.js'
import { withTenant } from './tenant.js'

/**
 * Uma venda so por tentativa e por orcamento — TRI-017 e TRI-023.
 *
 * O que so o banco prova: dois pedidos AO MESMO TEMPO, cada um na sua conexao, e
 * a venda gravada lida de volta para comparar com o reenvio.
 */

const DATABASE_URL = process.env.DATABASE_URL
const MIGRATION_URL = process.env.DATABASE_MIGRATION_URL ?? DATABASE_URL

const PARALLEL = 6

describe.skipIf(!DATABASE_URL)('uma venda so por tentativa e por orcamento', () => {
  let admin: Sql
  let sql: Sql
  let application: ConexaoDeAplicacao
  let companyId: string
  let userId: string
  let customerId: string
  let coffee: string
  let bread: string

  const context = (over: Partial<ExecutionContext> = {}): ExecutionContext => ({
    companyId,
    userId,
    role: 'owner',
    channel: 'app',
    requestId: 'req-teste',
    now: new Date('2026-12-23T13:00:00.000Z'),
    ...over,
  })

  const register = (ctx: ExecutionContext, input: CreateSaleInput) =>
    registerSale(
      {
        unitOfWork: createSaleUnitOfWork(sql),
        settings: {
          forSale: async () => ({
            taxRules: { regime: 'simples_nacional', defaultRate: 6 },
            cardFees: {
              rates: [
                { brand: 'visa', installments: 1, feeRatePercent: 2 },
                { brand: 'visa', installments: 3, feeRatePercent: 5 },
              ],
              settlementDays: 30,
            },
            discountPolicy: { maxDiscountRate: 100 },
          }),
        },
      },
      ctx,
      input,
    )

  const oneCoffee = (over: Partial<CreateSaleInput> = {}): CreateSaleInput => ({
    items: [{ productId: coffee, quantity: 1, unitPriceCents: 1000 }],
    payments: [{ method: 'cash', amountCents: 1000 }],
    ...over,
  })

  const newKey = () => `pdv-${randomUUID()}`

  async function product(description: string): Promise<string> {
    const id = randomUUID()
    await withTenant(
      sql,
      companyId,
      (tx) => tx`
        INSERT INTO products (id, company_id, description, internal_code, unit_of_measure,
                              sale_price_cents, cost_price_cents, stock)
        VALUES (${id}, ${companyId}, ${description}, ${id.slice(0, 8)}, 'un', 1000, 600, 100)
      `,
    )
    return id
  }

  async function openQuote(): Promise<string> {
    const quote = await createQuoteRepository(sql).create({
      companyId,
      customerId,
      customerName: 'Joana',
      validUntil: '2026-12-31',
      notes: null,
      discountCents: 0,
      totalCents: 1000,
      items: [{ productId: coffee, description: 'Cafe', quantity: 1, unitPriceCents: 1000 }],
      createdBy: userId,
      createdAt: new Date(),
    })
    return quote.id
  }

  const quoteDeps = () => ({
    quotes: createQuoteRepository(sql),
    audit: createAuditTrail(sql),
    timeZone: 'America/Sao_Paulo',
  })

  const stored = () =>
    withTenant(sql, companyId, async (tx) => {
      const [row] = await tx<{ sales: number; receivables: number; stock: number }[]>`
        SELECT (SELECT count(*)::int FROM sales WHERE company_id = ${companyId}) AS sales,
               (SELECT count(*)::int FROM receivables WHERE company_id = ${companyId}) AS receivables,
               (SELECT stock FROM products WHERE id = ${coffee}) AS stock
      `
      return row!
    })

  /** Dispara tudo junto e separa o que entrou do que foi recusado. */
  async function race<T>(attempts: Promise<T>[]) {
    const results = await Promise.allSettled(attempts)
    return {
      done: results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : [])),
      refused: results.flatMap((r) => (r.status === 'rejected' ? [r.reason as unknown] : [])),
    }
  }

  beforeAll(async () => {
    await migrate(MIGRATION_URL!)
    admin = postgres(DATABASE_URL!, { max: 2, onnotice: () => {} })
    application = await conectarComoAplicacao(admin, DATABASE_URL!, { max: PARALLEL })
    sql = application.sql
  }, 90_000)

  /* Loja nova por teste: a contagem de vendas e a prova. */
  beforeEach(async () => {
    companyId = randomUUID()
    userId = randomUUID()
    customerId = randomUUID()
    const cnpj = cnpjDeTeste('6')
    await withTenant(sql, companyId, async (tx) => {
      await tx`
        INSERT INTO companies (id, legal_name, cnpj, email, phone)
        VALUES (${companyId}, 'Loja Sem Repetir', ${cnpj}, ${`r@${cnpj}.local`}, '41999990000')
      `
      await tx`INSERT INTO users (id, name, email) VALUES (${userId}, 'Dono', ${`d${userId}@local`})`
      await tx`
        INSERT INTO company_users (company_id, user_id, role)
        VALUES (${companyId}, ${userId}, 'owner')
      `
      await tx`INSERT INTO customers (id, company_id, name) VALUES (${customerId}, ${companyId}, 'Joana')`
    })
    coffee = await product('Cafe')
    bread = await product('Pao')
  })

  afterAll(async () => {
    await application?.encerrar()
    await admin?.end({ timeout: 5 })
  })

  describe('a mesma chave — TRI-017', () => {
    it('reenvios iguais ao mesmo tempo dao uma venda, e todos recebem a mesma', async () => {
      const ctx = context({ idempotencyKey: newKey() })

      const { done, refused } = await race(
        Array.from({ length: PARALLEL }, () => register(ctx, oneCoffee())),
      )

      expect(refused).toEqual([])
      expect(new Set(done.map((r) => r.sale.id)).size).toBe(1)
      expect(done.filter((r) => !r.replayed)).toHaveLength(1)
      expect(await stored()).toEqual({ sales: 1, receivables: 1, stock: 99 })
    })

    it('conteudos diferentes ao mesmo tempo: um entra, os outros sabem qual entrou', async () => {
      const ctx = context({ idempotencyKey: newKey() })

      const { done, refused } = await race(
        [1, 2, 3].map((quantity) =>
          register(
            ctx,
            oneCoffee({
              items: [{ productId: coffee, quantity, unitPriceCents: 1000 }],
              payments: [{ method: 'cash', amountCents: quantity * 1000 }],
            }),
          ),
        ),
      )

      expect(done).toHaveLength(1)
      expect(refused).toHaveLength(2)
      for (const error of refused) {
        expect(error).toMatchObject({
          code: 'CONFLICT',
          details: { reason: 'sale_already_registered', sale: { id: done[0]!.sale.id, number: 1 } },
        })
      }
      expect((await stored()).sales).toBe(1)
    })

    it('le do banco tudo o que compara: cliente, itens, parcelas, troco e desconto', async () => {
      const ctx = context({ idempotencyKey: newKey() })
      const input: CreateSaleInput = {
        customerId,
        items: [
          { productId: coffee, quantity: 2, unitPriceCents: 1000 },
          { productId: bread, quantity: 1, unitPriceCents: 500 },
        ],
        discountCents: 100,
        payments: [
          { method: 'credit', amountCents: 900, installments: 3, brand: 'visa' },
          { method: 'pix', amountCents: 500 },
          { method: 'cash', amountCents: 2000 },
        ],
        notes: 'entregar amanha',
      }
      const { sale } = await register(ctx, input)
      expect(sale.changeCents).toBe(1000)

      expect(await register(ctx, input)).toMatchObject({ replayed: true, sale: { id: sale.id } })
      await expect(
        register(ctx, { ...input, items: [input.items[0]!], discountCents: 100 }),
      ).rejects.toMatchObject({
        details: {
          sale: { id: sale.id, number: 1, totalCents: 2400 },
          registeredItems: [
            { productId: coffee, description: 'Cafe', quantity: 2 },
            { productId: bread, description: 'Pao', quantity: 1 },
          ],
          missingItems: [],
          extraItems: [{ productId: bread, description: 'Pao', quantity: 1 }],
        },
      })
    })
  })

  describe('o mesmo orcamento — TRI-023', () => {
    it('duas vendas ao mesmo tempo: uma entra, e a outra nao grava nada', async () => {
      const quoteId = await openQuote()

      const { done, refused } = await race(
        Array.from({ length: PARALLEL }, () =>
          register(context({ idempotencyKey: newKey() }), oneCoffee({ quoteId })),
        ),
      )

      expect(done).toHaveLength(1)
      expect(refused).toHaveLength(PARALLEL - 1)
      for (const error of refused) {
        expect(error).toMatchObject({
          code: 'CONFLICT',
          details: { reason: 'quote_already_sold', sale: { id: done[0]!.sale.id, number: 1 } },
        })
      }
      expect(await stored()).toEqual({ sales: 1, receivables: 1, stock: 99 })
      expect(await createQuoteRepository(sql).findById(companyId, quoteId)).toMatchObject({
        status: 'converted',
        saleId: done[0]!.sale.id,
        saleNumber: 1,
      })
    })

    it('contra o cancelamento do orcamento ao mesmo tempo, so um vale', async () => {
      const quoteId = await openQuote()

      const [sale, cancellation] = await Promise.allSettled([
        register(context({ idempotencyKey: newKey() }), oneCoffee({ quoteId })),
        createQuoteRepository(sql).close(companyId, quoteId, {
          status: 'cancelled',
          saleId: null,
          closedAt: new Date(),
        }),
      ])

      const isSold = sale.status === 'fulfilled'
      const isCancelled = cancellation.status === 'fulfilled' && cancellation.value !== null
      expect(isSold).toBe(!isCancelled)
      expect((await stored()).sales).toBe(isSold ? 1 : 0)
    })

    it('a rota antiga continua: vende, converte depois, e o orcamento fica fechado', async () => {
      const quoteId = await openQuote()
      const { sale } = await register(context({ idempotencyKey: newKey() }), oneCoffee())

      expect(
        await convertQuote(quoteDeps(), context(), quoteId, { saleId: sale.id }),
      ).toMatchObject({ status: 'converted', saleId: sale.id })
      await expect(
        register(context({ idempotencyKey: newKey() }), oneCoffee({ quoteId })),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      expect((await stored()).sales).toBe(1)
    })

    /* Cancelar a venda nunca reabriu o orcamento, e continua assim. */
    it('cancelar a venda nao reabre o orcamento', async () => {
      const quoteId = await openQuote()
      const { sale } = await register(
        context({ idempotencyKey: newKey() }),
        oneCoffee({
          quoteId,
          customerId,
          payments: [{ method: 'credit', amountCents: 1000, brand: 'visa' }],
        }),
      )
      await cancelSale(
        {
          uow: createSaleCancellationUnitOfWork(sql, 'homologacao'),
          pendingInvoices: withoutInvoices(sql),
        },
        context(),
        {
          saleId: sale.id,
          reason: 'cliente desistiu',
        },
      )

      await expect(
        register(context({ idempotencyKey: newKey() }), oneCoffee({ quoteId })),
      ).rejects.toMatchObject({ details: { reason: 'quote_already_sold' } })
      expect(await stored()).toMatchObject({ sales: 1, stock: 100 })
    })

    it('orcamento de outra loja, ou que nao existe, e nao encontrado', async () => {
      const quoteId = await openQuote()
      const neighbour = randomUUID()
      const cnpj = cnpjDeTeste('6')
      await withTenant(
        sql,
        neighbour,
        (tx) => tx`
          INSERT INTO companies (id, legal_name, cnpj, email, phone)
          VALUES (${neighbour}, 'Vizinha', ${cnpj}, ${`v@${cnpj}.local`}, '41999990000')
        `,
      )
      const foreign = createSaleUnitOfWork(sql).transaction(neighbour, (tx) =>
        tx.lockQuote(quoteId),
      )

      expect(await foreign).toBeUndefined()
      await expect(register(context(), oneCoffee({ quoteId: randomUUID() }))).rejects.toMatchObject(
        { code: 'NOT_FOUND' },
      )
      expect((await stored()).sales).toBe(0)
    })
  })
})
