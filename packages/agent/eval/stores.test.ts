import { describe, expect, it } from 'vitest'
import { ctxDaEmpresa } from '../src/test-support/loja-de-teste.js'
import { storeWithSales } from './cases/stores.js'

/** Os casos esperam estes números: se a loja mudar, eles reprovariam um Buddy que acertou. */

const { useCases } = storeWithSales()
const ctx = ctxDaEmpresa()
const OCTOBER = { from: '2026-10-01', to: '2026-10-31' }
const SEPTEMBER = { from: '2026-09-01', to: '2026-09-30' }

async function soldIn(from: string, to: string, customerId?: string): Promise<number> {
  const filter = customerId === undefined ? {} : { customerId }
  const { summary } = await useCases.listSales(ctx, { from, to, page: 1, pageSize: 20, ...filter })
  return summary.netAfterFeesCents
}

describe('a loja com vendas', () => {
  it('responde pelo período e pelo cliente pedidos', async () => {
    expect(await soldIn('2026-10-06', '2026-10-06')).toBe(6_800)
    expect(await soldIn('2026-10-05', '2026-10-05')).toBe(2_500)
    expect(await soldIn('2026-10-04', '2026-10-04')).toBe(0)
    expect(await soldIn(SEPTEMBER.from, SEPTEMBER.to)).toBe(31_000)
    expect(await soldIn(OCTOBER.from, OCTOBER.to, 'cli-maria')).toBe(7_500)
    expect(await soldIn(OCTOBER.from, OCTOBER.to, 'cli-joao')).toBe(10_000)
  })

  it('tem o mesmo mês por qualquer consulta', async () => {
    expect((await useCases.revenueByMonth(ctx, SEPTEMBER)).totalNetCents).toBe(31_000)
    expect((await useCases.buildDre(ctx, SEPTEMBER)).netRevenueCents).toBe(31_000)
    expect(await useCases.buildDre(ctx, OCTOBER)).toMatchObject({
      netRevenueCents: 19_300,
      resultCents: 6_100,
    })
  })

  it('põe em primeiro quem mais comprou e o que mais saiu', async () => {
    const { customers } = await useCases.rankCustomers(ctx, { ...OCTOBER, limit: 10 })
    const { products } = await useCases.rankProducts(ctx, { ...OCTOBER, limit: 10 })
    expect(customers[0]).toMatchObject({ customerName: 'João', netCents: 10_000 })
    expect(products[0]).toMatchObject({ productName: 'café em grãos', quantity: 7 })
  })
})
