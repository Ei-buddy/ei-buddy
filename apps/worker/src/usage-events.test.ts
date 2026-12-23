import { randomUUID } from 'node:crypto'
import type { ServiceInvoiceResult } from '@na-regua/contracts'
import { InMemoryInvoices } from '@na-regua/core'
import {
  FAKE_PROJECT_KEY,
  startFakePostHog,
  type FakePostHog,
} from '@na-regua/usage-events/test-support'
import type { Queue } from 'bullmq'
import { Redis } from 'ioredis'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { consumirEmissao } from './consumers/invoice-issue.js'
import { consumirConsultaDeServico, consumirEmissaoDeServico } from './consumers/service-invoice.js'
import type { ConsumerDeps } from './consumers/types.js'
import { QUEUES, type QueueName } from './queues.js'

/**
 * O desfecho da nota, do job do worker ao PostHog — NR-413.
 *
 * A composicao e o SDK sao os de verdade; o endereco do PostHog e o de um servidor
 * nosso, o emissor e o falso e as notas moram na memoria. Que o Postgres tambem grava
 * uma vez so esta em `packages/db`. Os jobs rodam duas vezes: e o que o BullMQ faz
 * quando a conexao cai depois de a nota sair.
 */
const REQUESTED_AT = new Date('2026-12-22T15:00:00.000Z')
const BUYER = { document: '52998224725', name: 'Maria Compradora' }

const SUPER_ADMIN = randomUUID()

const stores = vi.hoisted(() => ({
  invoices: undefined as unknown,
  services: undefined as unknown,
  /** O item de cada venda: o conteudo da nota sai da venda, e nao do job (TRI-094). */
  soldItems: new Map<string, object>(),
}))

const saleOf = (saleId: string) => ({
  saleId,
  soldAt: REQUESTED_AT,
  discountCents: 0,
  returnedAmountCents: 0,
  items: [{ quantity: 1, returnedQuantity: 0, ...stores.soldItems.get(saleId) }],
  payments: [{ method: 'cash', amountCents: 4_990 }],
  recipient: BUYER,
  customer: BUYER,
})

vi.mock('@na-regua/db', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getClient: () => ({}),
  createInvoiceStore: () => stores.invoices,
  createSaleFiscalReader: () => ({
    forInvoice: async (_companyId: string, saleId: string) => saleOf(saleId),
  }),
  createServiceInvoiceRepository: () => stores.services,
  createUsageMeasurement: () => ({
    isMeasured: async ({ userId }: { userId?: string }) => userId !== SUPER_ADMIN,
  }),
}))

/** Grava o desfecho so se a nota ainda esperava por ele, como o repositorio de verdade. */
class InMemoryServiceInvoices {
  private readonly invoices = new Map<string, { status: string; checks: number }>()

  open(saleId: string): void {
    this.invoices.set(saleId, { status: 'processing', checks: 0 })
  }

  async saleForNfse(_companyId: string, saleId: string) {
    return saleOf(saleId)
  }

  async find(_companyId: string, saleId: string) {
    const invoice = this.invoices.get(saleId)
    return invoice && { ...invoice, requestedAt: REQUESTED_AT.toISOString() }
  }

  /** Os testes daqui pedem uma vez so: vale enquanto a nota espera. */
  async markSent(_companyId: string, saleId: string) {
    return this.invoices.get(saleId)?.status === 'processing'
  }

  async record(_companyId: string, saleId: string, result: ServiceInvoiceResult) {
    const invoice = this.invoices.get(saleId)
    if (invoice?.status !== 'processing') return false
    this.invoices.set(saleId, { status: result.status, checks: invoice.checks + 1 })
    return true
  }
}

/** O resumo de segunda-feira pede um; aqui ninguem conecta. */
const IDLE_REDIS = new Redis({ lazyConnect: true })

type Composition = typeof import('./composition.js')

describe('eventos de uso do worker — NR-413', () => {
  let composition: Composition
  let posthog: FakePostHog
  const store = randomUUID()
  const owner = randomUUID()
  const services = new InMemoryServiceInvoices()

  /** Sobe o worker, roda, encerra: devolve os eventos que chegaram nesse meio. */
  async function received(work: (deps: ConsumerDeps, checks: unknown[]) => Promise<unknown>) {
    const already = posthog.events.length
    const usage = await composition.buildUsageRecording()
    const checks: unknown[] = []
    const queue = { add: async (_name: string, check: unknown) => void checks.push(check) }
    const queues = new Map([[QUEUES.serviceInvoiceCheck, queue as unknown as Queue]])
    await work(
      composition.montarDeps(queues as Map<QueueName, Queue>, IDLE_REDIS, usage.recorder),
      checks,
    )
    await usage.close(5_000)
    return posthog.events.slice(already)
  }

  const invoiceJob = (saleId: string, over: { cfop?: string; requestedBy?: string } = {}) => {
    const item = {
      productId: 'produto-1',
      description: 'Camiseta basica',
      quantity: 1,
      unitPriceCents: 4_990,
      unitOfMeasure: 'un',
      ncm: '61091000',
      cfop: over.cfop ?? '5102',
      taxSituationCode: '102',
    }
    stores.soldItems.set(saleId, item)
    return {
      companyId: store,
      saleId,
      series: 1,
      environment: 'homologacao',
      requestedAt: REQUESTED_AT.toISOString(),
      requestedBy: over.requestedBy ?? owner,
      recipient: BUYER,
      items: [item],
      payments: [{ method: 'cash', amountCents: 4_990 }],
    }
  }

  function serviceJob(service = 'Corte') {
    const saleId = randomUUID()
    services.open(saleId)
    stores.soldItems.set(saleId, {
      description: service,
      unitPriceCents: 4_990,
      nbsCode: '101011000',
    })
    return {
      companyId: store,
      saleId,
      provider: { cnpj: '12345678000195', cityIbgeCode: '4106902', simplesNacional: 'me_epp' },
      service: { amountCents: 4_990, description: `1x ${service}`, nationalServiceCode: '060101' },
      recipient: BUYER,
      competenceDate: '2026-12-22',
      requestedAt: REQUESTED_AT.toISOString(),
      requestedBy: owner,
    }
  }

  const summary = (events: FakePostHog['events']) =>
    events.map(({ event, distinct_id, properties }) => [event, distinct_id, properties.user_id])

  beforeAll(async () => {
    posthog = await startFakePostHog()
    stores.invoices = new InMemoryInvoices()
    stores.services = services
    vi.stubEnv('NODE_ENV', 'test')
    vi.stubEnv('DATABASE_URL', 'postgresql://app:app@localhost:5432/ninguem')
    vi.stubEnv('REDIS_URL', process.env.REDIS_URL ?? 'redis://localhost:6379')
    vi.stubEnv('FISCAL_PROVIDER', 'fake')
    vi.stubEnv('FISCAL_AMBIENTE', 'homologacao')
    vi.stubEnv('SENTRY_ENVIRONMENT', '')
    vi.stubEnv('USAGE_EVENTS_ENABLED', 'true')
    vi.stubEnv('POSTHOG_PROJECT_KEY', FAKE_PROJECT_KEY)
    vi.stubEnv('POSTHOG_HOST', posthog.host)
    composition = await import('./composition.js')
  }, 90_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await posthog?.stop()
  })

  it('NFC-e autorizada e NFC-e recusada: uma vez cada, com o job repetido', async () => {
    const [good, bad] = [randomUUID(), randomUUID()]
    const events = await received(async (deps) => {
      for (const job of [invoiceJob(good), invoiceJob(bad, { cfop: '6102' })]) {
        await consumirEmissao(deps, job)
        await consumirEmissao(deps, job)
      }
    })
    expect(summary(events)).toEqual([
      ['invoice_authorized', store, owner],
      ['invoice_rejected', store, owner],
    ])
    expect(events[0]?.properties).toMatchObject({ platform: 'server' })
  }, 30_000)

  it('NFS-e: autorizada so quando a consulta descobre, e a recusada na hora', async () => {
    const [good, bad] = [serviceJob(), serviceJob('REJEITAR')]
    const events = await received(async (deps, checks) => {
      await consumirEmissaoDeServico(deps, bad)
      await consumirEmissaoDeServico(deps, good)
      await consumirConsultaDeServico(deps, checks[0])
      await consumirConsultaDeServico(deps, checks[0])
    })
    expect(summary(events)).toEqual([
      ['invoice_rejected', store, owner],
      ['invoice_authorized', store, owner],
    ])
  }, 30_000)

  it('a nota que o Super Admin pediu nao conta', async () => {
    const saleId = randomUUID()
    const events = await received((deps) =>
      consumirEmissao(deps, invoiceJob(saleId, { requestedBy: SUPER_ADMIN })),
    )
    expect(events).toEqual([])
  }, 30_000)

  it('com o PostHog travado a nota sai do mesmo jeito, e o worker encerra no prazo', async () => {
    const stuck = await startFakePostHog({ answer: 'hang' })
    vi.stubEnv('POSTHOG_HOST', stuck.host)
    vi.resetModules()
    const { buildUsageRecording, montarDeps } = await import('./composition.js')
    const usage = await buildUsageRecording()
    const deps = montarDeps(new Map(), IDLE_REDIS, usage.recorder)

    const startedAt = performance.now()
    expect((await consumirEmissao(deps, invoiceJob(randomUUID()))).outcome).toBe('authorized')
    expect(performance.now() - startedAt).toBeLessThan(2_000)
    await usage.close(500)
    expect(performance.now() - startedAt).toBeLessThan(4_000)
    await stuck.stop()
  }, 60_000)

  it('o interruptor geral desliga o worker tambem', async () => {
    vi.stubEnv('USAGE_EVENTS_ENABLED', 'false')
    vi.resetModules()
    const { buildUsageRecording } = await import('./composition.js')
    const usage = await buildUsageRecording()
    expect(usage.offReason).toMatch(/USAGE_EVENTS_ENABLED/)
    expect(usage.recorder).toBeUndefined()
  }, 60_000)

  it('nada do que saiu fala da compradora, do produto, do valor ou da loja', () => {
    const everything = posthog.sentText()
    expect(everything).toContain('invoice_authorized')
    expect(everything).not.toMatch(/Maria|52998224725|Camiseta|Corte|4990/)
  })
})
