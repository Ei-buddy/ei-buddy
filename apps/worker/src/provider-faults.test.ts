import { randomUUID } from 'node:crypto'
import { InMemoryInvoices } from '@na-regua/core'
import { connectProviderFaults } from '@na-regua/provider-faults/control'
import { Redis } from 'ioredis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { consumirEmissao } from './consumers/invoice-issue.js'

/**
 * O worker obedece ao controle de falhas, e so quando foi mandado — NR-422.
 *
 * A guarda de notas e a de memoria, no lugar do Postgres; o resto e a composicao
 * de verdade, com o Redis de verdade. Sem `REDIS_URL` a parte do Redis e pulada.
 */
const REDIS_URL = process.env.REDIS_URL

const wasLoaded = vi.hoisted(() => vi.fn())
const store = vi.hoisted(() => ({ current: undefined as InMemoryInvoices | undefined }))

const { SOLD_ITEM, PAYMENTS } = vi.hoisted(() => ({
  SOLD_ITEM: {
    productId: 'produto-1',
    description: 'Camiseta basica',
    quantity: 1,
    unitPriceCents: 4_990,
    unitOfMeasure: 'un',
    ncm: '61091000',
    cfop: '5102',
    taxSituationCode: '102',
  },
  PAYMENTS: [{ method: 'cash', amountCents: 4_990 }],
}))

vi.mock('@na-regua/provider-faults', async (importOriginal) => {
  wasLoaded()
  return importOriginal()
})
vi.mock('@na-regua/db', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getClient: () => ({}),
  createInvoiceStore: () => store.current,
  createSaleFiscalReader: () => ({
    forInvoice: async (_companyId: string, saleId: string) => ({
      saleId,
      returnedAmountCents: 0,
      items: [{ ...SOLD_ITEM, returnedQuantity: 0 }],
      payments: PAYMENTS,
    }),
  }),
}))

async function workerWith(over: Record<string, string>) {
  vi.resetModules()
  const environment = {
    NODE_ENV: 'test',
    REDIS_URL: REDIS_URL ?? 'redis://localhost:6379',
    DATABASE_URL: 'postgresql://app:app@localhost:5432/ninguem',
    FISCAL_PROVIDER: 'fake',
    PROVIDER_FAULTS: '',
    ...over,
  }
  for (const [name, value] of Object.entries(environment)) vi.stubEnv(name, value)
  const { montarDeps } = await import('./composition.js')
  return montarDeps(new Map(), new Redis({ lazyConnect: true }))
}

const invoiceJob = (companyId: string) => ({
  companyId,
  saleId: randomUUID(),
  series: 1,
  requestedAt: '2026-09-02T13:00:00.000Z',
  items: [SOLD_ITEM],
  payments: PAYMENTS,
})

describe('controle de falhas no worker — NR-422', () => {
  beforeEach(() => {
    wasLoaded.mockClear()
    store.current = new InMemoryInvoices()
  })
  afterEach(() => vi.unstubAllEnvs())

  it.each(['', '0', 'true', 'lixo'])(
    'com PROVIDER_FAULTS=%j o codigo nem e carregado',
    async (value) => {
      await workerWith({ PROVIDER_FAULTS: value })
      await workerWith({ PROVIDER_FAULTS: value, NODE_ENV: 'production' })
      expect(wasLoaded).not.toHaveBeenCalled()
    },
    30_000,
  )

  it('em producao com `1` o processo nao sobe, e o codigo nao e carregado', async () => {
    await expect(workerWith({ PROVIDER_FAULTS: '1', NODE_ENV: 'production' })).rejects.toThrow(
      /PROVIDER_FAULTS/,
    )
    expect(wasLoaded).not.toHaveBeenCalled()
  }, 30_000)

  it.skipIf(!REDIS_URL)(
    'com a nota fora do ar o job falha para a fila tentar de novo, e sai quando volta',
    async () => {
      const deps = await workerWith({ PROVIDER_FAULTS: '1' })
      const companyId = randomUUID()
      const job = invoiceJob(companyId)
      const control = await connectProviderFaults(REDIS_URL)
      try {
        const { requestedAt } = job
        await store.current!.open(companyId, job.saleId, {
          requestedAt: new Date(requestedAt),
          requestedBy: null,
        })
        await control.goDown('fiscal', companyId, { afterProcessing: true })
        await expect(consumirEmissao(deps, job)).rejects.toThrow('fetch failed')
        expect(await control.hits('fiscal', companyId)).toBe(1)
        expect((await consumirEmissao(deps, invoiceJob(randomUUID()))).outcome).toBe('authorized')

        await control.comeBack('fiscal', companyId)
        expect(await consumirEmissao(deps, job)).toMatchObject({
          outcome: 'authorized',
          detalhes: { number: 1 },
        })
      } finally {
        await control.close()
      }
    },
    30_000,
  )
})
