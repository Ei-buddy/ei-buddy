import { randomUUID } from 'node:crypto'
import type { CreateSaleInput, PaymentMethod, SaleReturnOutput } from '@na-regua/contracts'
import { type ExecutionContext, registerSale, returnSaleItems } from '@na-regua/core'
import postgres from 'postgres'
import { migrate } from './migrate.js'
import { createSaleReturnUnitOfWork } from './sale-cancellation.js'
import { createSaleUnitOfWork } from './sale-unit-of-work.js'
import { withTenant } from './tenant.js'
import { cnpjDeTeste, conectarComoAplicacao, withoutInvoices } from './test-support.js'

/**
 * Uma loja que vende e recebe devolucao pelos casos de uso de verdade. NAO e exportada
 * pelo `index.ts`: e apoio de teste, para a conta da devolucao e a da nota serem
 * conferidas sobre as mesmas vendas.
 */

export type Product = 'coffee' | 'cookie' | 'haircut' | 'shave'
export type Line = readonly [product: Product, quantity: number, unitPriceCents: number]
export type Return = readonly (readonly [product: Product, quantity: number])[]
type Payment = CreateSaleInput['payments'][number]

export const isService = (product: Product) => product === 'haircut' || product === 'shave'

export const pay = (
  method: PaymentMethod,
  amountCents: number,
  installments?: number,
): Payment => ({
  method,
  amountCents,
  ...(installments === undefined ? {} : { installments }),
})

export type TestStore = Awaited<ReturnType<typeof openTestStore>>

export async function openTestStore(databaseUrl: string, migrationUrl: string, prefix: string) {
  await migrate(migrationUrl)
  const admin = postgres(databaseUrl, { max: 2, onnotice: () => {} })
  const application = await conectarComoAplicacao(admin, databaseUrl)
  const { sql } = application

  const companyId = randomUUID()
  const userId = randomUUID()
  const customerId = randomUUID()
  const productIds: Record<Product, string> = {
    coffee: randomUUID(),
    cookie: randomUUID(),
    haircut: randomUUID(),
    shave: randomUUID(),
  }
  const inTenant = <T>(work: Parameters<typeof withTenant<T>>[2]) =>
    withTenant(sql, companyId, work)

  const cnpj = cnpjDeTeste(prefix)
  await admin`
    INSERT INTO users (id, name, email) VALUES (${userId}, 'Ana', ${`ana@${cnpj}.local`})
  `
  await inTenant(async (tx) => {
    await tx`
      INSERT INTO companies (id, legal_name, cnpj, email, phone, city, state,
                             national_service_code)
      VALUES (${companyId}, 'Loja da Devolucao', ${cnpj}, ${`c@${cnpj}.local`}, '41999990000',
              'Curitiba', 'PR', '060101')
    `
    await tx`
      INSERT INTO customers (id, company_id, name, wallet_limit_cents)
      VALUES (${customerId}, ${companyId}, 'Cliente de Teste', 100000000)
    `
    for (const [name, id] of Object.entries(productIds)) {
      const service = isService(name as Product)
      await tx`
        INSERT INTO products (id, company_id, description, internal_code, unit_of_measure,
                              sale_price_cents, stock, ncm, cfop, tax_situation_code, nbs_code)
        VALUES (${id}, ${companyId}, ${name}, ${name}, 'un', 1000, 1000,
                ${service ? null : '09012100'}, ${service ? null : '5102'},
                ${service ? null : '102'}, ${service ? '101011000' : null})
      `
    }
  })

  const context = (): ExecutionContext => ({
    companyId,
    userId,
    role: 'owner',
    channel: 'app',
    requestId: 'req-teste',
    now: new Date(),
  })

  return {
    sql,
    companyId,
    customerId,
    context,
    inTenant,

    /** Sem pagamentos ditos, e tudo em dinheiro. */
    async sell(lines: readonly Line[], discountCents = 0, payments?: readonly Payment[]) {
      const items = lines.map(([product, quantity, unitPriceCents]) => ({
        productId: productIds[product],
        quantity,
        unitPriceCents,
      }))
      const gross = items.reduce((sum, i) => sum + i.unitPriceCents * i.quantity, 0)
      const charged = gross - discountCents
      const { sale } = await registerSale(
        {
          unitOfWork: createSaleUnitOfWork(sql),
          settings: {
            forSale: async () => ({
              taxRules: { regime: 'simples_nacional', defaultRate: 6 },
              cardFees: {
                rates: [{ brand: 'unknown', installments: 3, feeRatePercent: 5 }],
                settlementDays: 30,
              },
              discountPolicy: { maxDiscountRate: 100 },
            }),
          },
        },
        context(),
        {
          customerId,
          items,
          ...(discountCents === 0 ? {} : { discountCents }),
          payments: [...(payments ?? [pay('cash', charged)])],
        },
      )
      return { saleId: sale.id, charged }
    },

    giveBack: (saleId: string, items: Return): Promise<SaleReturnOutput> =>
      returnSaleItems(
        {
          returns: createSaleReturnUnitOfWork(sql, 'homologacao'),
          pendingInvoices: withoutInvoices(sql),
        },
        context(),
        {
          saleId,
          reason: 'defeito',
          items: items.map(([product, quantity]) => ({ productId: productIds[product], quantity })),
        },
      ),

    async close() {
      await application.encerrar()
      await admin.end({ timeout: 5 })
    },
  }
}
