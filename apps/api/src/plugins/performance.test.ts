import { randomUUID } from 'node:crypto'
import { AppError } from '@na-regua/core'
import {
  createErrorReporter,
  createPerformanceMonitor,
  readResponseTimes,
  traced,
  type PerformanceMonitor,
} from '@na-regua/observability/node'
import {
  ANY_PERSONAL,
  createCapturingTransport,
  createFakeProvider,
  FAKE_DSN,
  PERSONAL,
  SENTENCE,
  type FakeProvider,
} from '@na-regua/observability/test-support'
import { Queue } from 'bullmq'
import Fastify, { type FastifyInstance } from 'fastify'
import { Redis } from 'ioredis'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createInvoiceQueue } from '../invoice-queue.js'
import { registerErrorHandler } from './error-handler.js'
import { registerErrorReporting } from './error-reporting.js'
import {
  buildLoggerOptions,
  generateRequestId,
  registerLogging,
  REQUEST_ID_HEADER,
} from './logging.js'
import { recordBuddyReply, registerPerformance } from './performance.js'

/**
 * Do pedido HTTP ate o traco e o p95 da semana — spec 014, NR-407.
 *
 * Fastify, `fetch`, SDK do Sentry e Redis de verdade; so o provedor e o destino do
 * Sentry sao falsos.
 */

const REDIS_URL = process.env.REDIS_URL
const HOUR = 60 * 60_000

let app: FastifyInstance
let monitor: PerformanceMonitor
let provider: FakeProvider
let redis: Redis
let keyPrefix: string

beforeEach(async () => {
  keyPrefix = `teste-tempo-${randomUUID()}:`
  redis = new Redis(REDIS_URL ?? '', { keyPrefix, lazyConnect: true })
  provider = await createFakeProvider((_request, response) => {
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify(PERSONAL))
  })
})

afterEach(async () => {
  await app?.close()
  await monitor?.close(500)
  await provider.close()
  for (const key of await redis.keys(`${keyPrefix}*`)) await redis.del(key.slice(keyPrefix.length))
  redis.disconnect()
})

async function buildApp(store: Redis = redis) {
  const sentry = createCapturingTransport()
  const destination = {
    service: 'api',
    dsn: FAKE_DSN,
    environment: 'staging',
    release: '0d7df384',
    transport: sentry.transport,
  } as const
  const { reporter } = await createErrorReporter(destination)
  monitor = await createPerformanceMonitor({
    ...destination,
    tracesSampleRate: '1',
    store,
    log: () => undefined,
    providerHosts: { [provider.host]: 'asaas' },
  })
  const logLines: string[] = []
  app = Fastify({
    logger: {
      ...buildLoggerOptions('info'),
      stream: { write: (line: string) => logLines.push(line) },
    },
    genReqId: generateRequestId,
  })
  registerLogging(app)
  registerErrorReporting(app, reporter)
  registerPerformance(app, monitor)
  registerErrorHandler(app)

  async function registerManualCharge(search: string): Promise<unknown> {
    const response = await fetch(`${provider.url}/v3/customers/${PERSONAL.cpfDigits}?q=${search}`, {
      method: 'POST',
      body: SENTENCE,
      headers: { authorization: PERSONAL.name },
    })
    return response.json()
  }
  app.post<{ Querystring: { busca: string } }>('/clientes/:id/cobrancas', async (request) =>
    traced(registerManualCharge)(encodeURIComponent(request.query.busca)),
  )
  app.get('/clientes/:id', async () => {
    throw new Error(SENTENCE)
  })
  app.get('/clientes', async () => {
    throw AppError.forbidden()
  })
  app.get('/health', async () => ({ status: 'ok' }))
  /* Sem `async`: a rota devolve o proprio `reply`, que tambem tem `then`. */
  app.get('/sincrona', (_request, reply) => reply.code(202).send({ ok: true }))
  app.get('/callback', (_request, reply) => {
    setTimeout(() => void reply.send({ ok: true }), 5)
  })

  const finish = async () => {
    await monitor.close(1_000)
    await reporter.flush(1_000)
  }
  return { sentry, logLines, finish }
}

const thisWeek = () => ({
  from: new Date(Date.now() - HOUR),
  to: new Date(Date.now() + HOUR),
})

describe.skipIf(!REDIS_URL)('da requisicao ao traco e ao p95', () => {
  it('liga requisicao, caso de uso e provedor, sem dado pessoal em lugar nenhum', async () => {
    const { sentry, finish } = await buildApp()
    const response = await app.inject({
      method: 'POST',
      url: `/clientes/${PERSONAL.cpfDigits}/cobrancas?busca=${encodeURIComponent(SENTENCE)}`,
      headers: { cookie: `nome=${PERSONAL.name}`, 'x-forwarded-for': '203.0.113.7' },
      payload: PERSONAL,
    })
    expect(response.json()).toEqual(PERSONAL)
    await finish()

    const [trace] = sentry.traces()
    expect(trace).toMatchObject({
      transaction: 'POST /clientes/:id/cobrancas',
      tags: { requestId: response.headers[REQUEST_ID_HEADER] },
    })
    expect(trace?.spans.map(({ op, description }) => [op, description])).toEqual([
      ['http.client', 'asaas'],
      ['use_case', 'registerManualCharge'],
      ['handler', '/clientes/:id/cobrancas'],
    ])
    const raw = sentry.envelopes.join('\n')
    expect(raw).not.toMatch(ANY_PERSONAL)
    expect(raw).not.toMatch(/203\.0\.113|127\.0\.0\.1|cookie|authorization/)

    const stored = await Promise.all(
      (await redis.keys(`${keyPrefix}*`)).map((key) => redis.hgetall(key.slice(keyPrefix.length))),
    )
    expect(JSON.stringify(stored)).not.toMatch(ANY_PERSONAL)
    expect(await readResponseTimes(redis, thisWeek())).toMatchObject({
      status: 'ok',
      times: [
        { kind: 'provider', name: 'asaas', count: 1, status: 'no_target' },
        {
          kind: 'route',
          name: 'POST /clientes/:id/cobrancas',
          count: 1,
          target: { p95Ms: 800, requirement: 'RNF-002' },
        },
      ],
    })
  })

  it('o erro, o log e o traco tem o mesmo requestId', async () => {
    const { sentry, logLines, finish } = await buildApp()
    const response = await app.inject({ method: 'GET', url: `/clientes/${randomUUID()}` })
    await finish()

    const { requestId } = response.json<{ requestId: string }>()
    const sent = sentry.events() as unknown as { type?: string; tags: { requestId: string } }[]
    expect(sent.map(({ type }) => type).sort()).toEqual(['transaction', undefined])
    expect(sent.map(({ tags }) => tags.requestId)).toEqual([requestId, requestId])
    expect(logLines.every((line) => line.includes(requestId))).toBe(true)
    expect(sentry.envelopes.join()).not.toMatch(ANY_PERSONAL)
  })

  it('mede toda resposta, tambem a recusada e a que nao tem rota; a de saude, nao', async () => {
    const { sentry, finish } = await buildApp()
    for (const url of [
      '/clientes',
      `/${PERSONAL.cpfDigits}`,
      '/health',
      '/sincrona',
      '/callback',
    ]) {
      await app.inject({ method: 'GET', url })
    }
    await app.inject({ method: 'HEAD', url: '/clientes' })
    await finish()

    const reading = await readResponseTimes(redis, thisWeek())
    expect(
      reading.status === 'ok' && reading.times.map(({ name, count }) => [name, count]),
    ).toEqual([
      ['GET /callback', 1],
      ['GET /clientes', 1],
      ['GET /sincrona', 1],
      ['GET unmatched', 1],
      ['HEAD /clientes', 1],
    ])
    const places = sentry.traces().map(({ transaction }) => transaction)
    expect(places).toEqual(['GET /clientes', 'GET /sincrona', 'GET /callback', 'HEAD /clientes'])
    expect(sentry.traces()[0]?.contexts.trace.status).toBe('permission_denied')
    /* Um passo por handler, tambem no HEAD que o Fastify cria a partir do GET. */
    expect(sentry.traces().at(-1)?.spans).toHaveLength(1)
  })

  it('medir nao muda o que a rota responde', async () => {
    await buildApp()
    const sync = await app.inject({ method: 'GET', url: '/sincrona' })
    expect([sync.statusCode, sync.json()]).toEqual([202, { ok: true }])
    const callback = await app.inject({ method: 'GET', url: '/callback' })
    expect([callback.statusCode, callback.json()]).toEqual([200, { ok: true }])
  })

  it('a nota pedida leva o traco na fila, fora do conteudo do job', async () => {
    const { sentry, finish } = await buildApp()
    const connection = new Redis(REDIS_URL!, { maxRetriesPerRequest: null })
    const prefix = `teste-traco-${randomUUID()}`
    const invoices = createInvoiceQueue(connection, 'homologacao', { prefix })
    const companyId = randomUUID()
    const saleId = randomUUID()
    app.post('/vendas/:id/nota', async () => {
      await invoices.enqueue({ companyId, saleId } as Parameters<typeof invoices.enqueue>[0])
      return {}
    })
    await app.inject({ method: 'POST', url: `/vendas/${saleId}/nota` })
    await finish()

    const queue = new Queue('invoice-issue', { connection, prefix })
    const [job] = await queue.getJobs()
    await queue.obliterate({ force: true })
    await queue.close()
    connection.disconnect()
    const { trace_id: traceId } = sentry.traces()[0]!.contexts.trace
    expect(job?.opts.telemetry?.metadata).toMatch(new RegExp(`^${traceId}-[0-9a-f]{16}$`))
    expect(job?.data).toEqual({ companyId, saleId, environment: 'homologacao' })
  })

  it('o Buddy tem a meta dele, por tipo de resposta', async () => {
    const { finish } = await buildApp()
    recordBuddyReply('answer', 4_900)
    recordBuddyReply('confirmation', 9_000)
    recordBuddyReply('ignored', 1)
    await finish()

    expect(await readResponseTimes(redis, thisWeek())).toMatchObject({
      times: [
        { kind: 'buddy', name: 'answer', status: 'within', target: { p95Ms: 5_000 } },
        { kind: 'buddy', name: 'proposal', status: 'over', target: { p95Ms: 8_000 } },
      ],
    })
  })

  it('com o Redis fora do ar, a resposta e a mesma', async () => {
    /* As opcoes de `getRedis`, numa porta sem ninguem. */
    const dead = new Redis('redis://127.0.0.1:1', {
      maxRetriesPerRequest: 1,
      lazyConnect: true,
      retryStrategy: () => null,
    })
    dead.on('error', () => undefined)
    const { finish } = await buildApp(dead)
    const response = await app.inject({ method: 'GET', url: '/sincrona' })
    expect(response.statusCode).toBe(202)
    await expect(finish()).resolves.toBeUndefined()
    expect(await readResponseTimes(dead, thisWeek())).toEqual({
      status: 'no_data',
      reason: 'unavailable',
    })
  })
})
