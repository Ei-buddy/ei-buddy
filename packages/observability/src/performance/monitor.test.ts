import { hostname } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import type { TransactionEvent } from '@sentry/core'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ANY_PERSONAL,
  createBrokenTransport,
  createCapturingTransport,
  createFakeProvider,
  createMemoryStore,
  FAKE_DSN,
  PERSONAL,
  SENTENCE,
  type FakeProvider,
} from '../test-support/index.ts'
import { buildAllowedTrace } from './allowed-trace.ts'
import {
  createPerformanceMonitor,
  type PerformanceMonitor,
  type PerformanceMonitorConfig,
} from './monitor.ts'
import { providerOf } from './provider-calls.ts'
import { queueTrace, traced, tracedAll, withEmailDelivery } from './trace.ts'

/** O traco, em bytes, como chegaria ao Sentry — FR-003, FR-005 e FR-007. */

const REQUEST_ID = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b01'
const TRACE_ID = '3f0c1c525d0f4c1e9a550d6f6f3a1b01'
const REQUEST = { route: '/customers/:id', method: 'POST', requestId: REQUEST_ID }
const COMMIT = '0d7df3840d7df3840d7df3840d7df3840d7df384'

let monitor: PerformanceMonitor | undefined
let provider: FakeProvider | undefined

afterEach(async () => {
  await monitor?.close(200)
  await provider?.close()
  monitor = undefined
  provider = undefined
})

async function start(change: Partial<PerformanceMonitorConfig> = {}) {
  const sentry = createCapturingTransport()
  const store = createMemoryStore()
  monitor = await createPerformanceMonitor({
    service: 'api',
    dsn: FAKE_DSN,
    environment: 'staging',
    release: COMMIT,
    tracesSampleRate: '1',
    store,
    log: () => undefined,
    transport: sentry.transport,
    ...change,
  })
  return { sentry, store, monitor }
}

const fieldsOf = (store: ReturnType<typeof createMemoryStore>): string[] =>
  [...store.hashes.values()].flatMap((hash) => Object.keys(hash)).sort()

describe('o traco', () => {
  it('liga requisicao, caso de uso e provedor, e so tem os campos da lista', async () => {
    provider = await createFakeProvider((_request, response) => response.end('{}'))
    const { url, host } = provider
    const { sentry, monitor } = await start({ providerHosts: { [host]: 'asaas' } })
    async function registerCharge(): Promise<void> {
      await (await fetch(`${url}/v3/payments`, { method: 'POST' })).text()
    }

    const timer = monitor.startRequest(REQUEST)
    await timer.run(() => traced(registerCharge)())
    timer.finish(201)
    await monitor.close(1_000)

    const [trace] = sentry.traces()
    expect(trace).toMatchObject({
      type: 'transaction',
      transaction: 'POST /customers/:id',
      tags: { service: 'api', route: '/customers/:id', method: 'POST', requestId: REQUEST_ID },
      contexts: {
        trace: {
          trace_id: TRACE_ID,
          op: 'http.server',
          status: 'ok',
          data: { 'http.response.status_code': 201 },
        },
      },
    })
    const spans = new Map(trace?.spans.map((span) => [span.op, span]))
    expect(spans.get('handler')?.parent_span_id).toBe(trace?.contexts.trace.span_id)
    expect(spans.get('use_case')).toMatchObject({
      description: 'registerCharge',
      parent_span_id: spans.get('handler')?.span_id,
    })
    expect(spans.get('http.client')).toMatchObject({
      description: 'asaas',
      parent_span_id: spans.get('use_case')?.span_id,
      data: { 'http.request.method': 'POST', 'http.response.status_code': 200 },
    })

    /* Chave nova = decisao nova sobre o que sai. */
    expect(Object.keys(trace ?? {}).sort()).toEqual([
      'contexts',
      'environment',
      'event_id',
      'platform',
      'release',
      'sdk',
      'spans',
      'start_timestamp',
      'tags',
      'timestamp',
      'transaction',
      'transaction_info',
      'type',
    ])
    expect(Object.keys(trace?.contexts ?? {})).toEqual(['trace'])
    expect(Object.keys(trace?.spans[0] ?? {}).sort()).toEqual([
      'data',
      'description',
      'op',
      'parent_span_id',
      'span_id',
      'start_timestamp',
      'status',
      'timestamp',
      'trace_id',
    ])
    const [header] = sentry.envelopes.join('\n').split('\n')
    expect(JSON.parse(header ?? '{}')).toMatchObject({
      trace: { trace_id: TRACE_ID, sample_rate: '1', transaction: 'POST /customers/:id' },
    })
  })

  it('dado pessoal na URL, na busca, no corpo, no cabecalho e na resposta nao sai', async () => {
    provider = await createFakeProvider((_request, response) => {
      response.writeHead(422, { 'x-customer': PERSONAL.cpf, 'content-type': 'application/json' })
      response.end(JSON.stringify(PERSONAL))
    })
    const { url } = provider
    const { sentry, store, monitor } = await start()
    async function lookupCustomer(): Promise<void> {
      const response = await fetch(
        `${url}/customers/${PERSONAL.cpfDigits}?${new URLSearchParams(PERSONAL).toString()}`,
        { method: 'POST', body: SENTENCE, headers: { 'x-email': PERSONAL.email } },
      )
      throw new Error(await response.text())
    }

    const timer = monitor.startRequest(REQUEST)
    await expect(timer.run(() => traced(lookupCustomer)())).rejects.toThrow()
    timer.finish(500)
    await monitor.close(1_000)

    const raw = sentry.envelopes.join('\n')
    expect(sentry.traces()).toHaveLength(1)
    expect(sentry.traces()[0]?.spans).toHaveLength(3)
    expect(raw).not.toMatch(ANY_PERSONAL)
    expect(raw).not.toContain(url)
    expect(raw).not.toContain('127.0.0.1')
    expect(raw).not.toContain(hostname())
    expect(raw).not.toMatch(/ip_address|server_name|"auto"|breadcrumbs|request"/)
    expect(fieldsOf(store).join()).not.toMatch(ANY_PERSONAL)
  })

  it('no lugar da rota ou do nome do passo tambem nao', async () => {
    const { sentry, store, monitor } = await start()
    const wrong = monitor.startRequest({
      ...REQUEST,
      route: `/customers/${PERSONAL.cpfDigits}`,
      method: PERSONAL.name,
    })
    wrong.finish(200)
    const timer = monitor.startRequest(REQUEST)
    const useCases = tracedAll({ [PERSONAL.name]: async () => undefined })
    await timer.run(() => useCases[PERSONAL.name]?.())
    timer.finish(200)
    await monitor.close(1_000)

    expect(sentry.traces()).toHaveLength(1)
    expect(sentry.traces()[0]?.spans.map(({ op }) => op)).toEqual(['handler'])
    expect(sentry.envelopes.join()).not.toMatch(ANY_PERSONAL)
    expect(fieldsOf(store).join()).not.toMatch(ANY_PERSONAL)
  })

  /* O SDK pode acrescentar campo numa versao nova; a lista remonta do zero. */
  it('o que o SDK acrescentasse ao evento cairia na lista', () => {
    const polluted = {
      type: 'transaction',
      start_timestamp: 1,
      timestamp: 2,
      transaction: SENTENCE,
      server_name: PERSONAL.name,
      user: { email: PERSONAL.email },
      request: { url: `/customers?cpf=${PERSONAL.cpf}`, data: SENTENCE },
      extra: { ...PERSONAL },
      breadcrumbs: [{ message: SENTENCE }],
      tags: { queue: 'invoice-issue', name: PERSONAL.name, requestId: PERSONAL.cpf },
      contexts: {
        customer: { ...PERSONAL },
        trace: {
          trace_id: TRACE_ID,
          span_id: '0123456789abcdef',
          op: 'queue.process',
          status: PERSONAL.name,
          data: { 'url.full': SENTENCE, 'http.response.status_code': PERSONAL.phone },
        },
      },
      spans: [
        {
          op: 'http.client',
          description: 'asaas',
          trace_id: PERSONAL.cpf,
          span_id: '0123456789abcdef',
          parent_span_id: '0123456789abcdef',
          start_timestamp: 1,
          timestamp: 2,
          status: 'ok',
          data: { 'db.statement': SENTENCE, 'http.request.method': PERSONAL.name },
        },
        { op: 'db', description: `select '${PERSONAL.cpf}'`, data: {} },
      ],
    } as unknown as TransactionEvent

    const built = buildAllowedTrace(polluted, { publicKey: 'abc', sampleRate: 0.1 })
    expect(built?.spans).toHaveLength(1)
    expect(built?.transaction).toBe('invoice-issue')
    expect(JSON.stringify(built)).not.toMatch(ANY_PERSONAL)
  })

  it('o que ninguem esperou nao entra depois, e mil passos param em 50', async () => {
    const { sentry, monitor } = await start()
    const step = traced(async function sweepCompany() {})
    const timer = monitor.startRequest(REQUEST)
    let late: Promise<void> | undefined
    await timer.run(async () => {
      for (let index = 0; index < 1_000; index += 1) await step()
      late = traced(async function purgeLater() {
        await wait(30)
      })()
    })
    timer.finish(200)
    await late
    await monitor.close(1_000)

    expect(sentry.traces()[0]?.spans).toHaveLength(50)
  })
})

describe('job do worker', () => {
  it('continua o traco da requisicao que o enfileirou, com o mesmo requestId', async () => {
    const { sentry, monitor } = await start()
    const timer = monitor.startRequest(REQUEST)
    const parent = timer.run(() => queueTrace().telemetry?.metadata)
    timer.finish(202)
    await monitor.runJob({ queue: 'invoice-issue', attempt: 2, parent }, async () => undefined)
    await monitor.close(1_000)

    const [request, job] = sentry.traces()
    expect(job).toMatchObject({
      transaction: 'invoice-issue',
      tags: { queue: 'invoice-issue', attempt: '2', requestId: REQUEST_ID },
      contexts: {
        trace: {
          trace_id: TRACE_ID,
          op: 'queue.process',
          parent_span_id: request?.spans[0]?.span_id,
        },
      },
    })
  })

  it('que falha sai como falha, e o erro segue para o BullMQ', async () => {
    const { sentry, store, monitor } = await start()
    const failing = monitor.runJob({ queue: 'invoice-issue', attempt: 1, parent: SENTENCE }, () =>
      Promise.reject(new Error(SENTENCE)),
    )
    await expect(failing).rejects.toThrow(SENTENCE)
    await monitor.close(1_000)

    expect(sentry.traces()[0]?.contexts.trace.status).toBe('internal_error')
    expect(sentry.envelopes.join()).not.toMatch(ANY_PERSONAL)
    expect(fieldsOf(store)).toHaveLength(1)
  })
})

describe('provedor', () => {
  it.each([
    ['https://api.openai.com', 'openai'],
    ['https://graph.facebook.com', 'meta'],
    ['https://homologacao.focusnfe.com.br', 'focusnfe'],
    ['https://focusnfe.s3.sa-east-1.amazonaws.com', 'focusnfe'],
    ['https://api-sandbox.asaas.com', 'asaas'],
    ['https://brasilapi.com.br', 'brasilapi'],
    ['https://nominatim.openstreetmap.org', 'nominatim'],
    ['https://notasaas.com', 'other'],
    ['https://maria-souza.exemplo.com.br', 'other'],
  ])('%s e %s', (origin, name) => {
    expect(providerOf(origin, {})).toBe(name)
  })

  it('conta o corpo que demora, a queda, o prazo estourado e o e-mail', async () => {
    provider = await createFakeProvider((request, response) => {
      if (request.url === '/down') return void request.socket.destroy()
      if (request.url === '/silent') return
      response.write('{')
      setTimeout(() => response.end('}'), 120)
    })
    const { url, host } = provider
    const { sentry, store, monitor } = await start({ providerHosts: { [host]: 'openai' } })
    const timer = monitor.startRequest(REQUEST)
    await timer.run(async () => {
      await (await fetch(`${url}/slow`)).text()
      await fetch(`${url}/down`).catch(() => undefined)
      for (const path of ['/silent', '/slow']) {
        await fetch(url + path, { signal: AbortSignal.timeout(20) })
          .then((response) => response.text())
          .catch(() => undefined)
      }
      await withEmailDelivery(async () => undefined)
    })
    timer.finish(200)
    await monitor.close(1_000)

    const spans = sentry.traces()[0]?.spans ?? []
    const calls = spans.filter(({ op }) => op === 'http.client')
    expect(calls.map(({ status }) => status)).toEqual([
      'ok',
      'unavailable',
      'unavailable',
      'unavailable',
    ])
    const [slow] = calls
    expect((slow?.timestamp ?? 0) - (slow?.start_timestamp ?? 0)).toBeGreaterThan(0.1)
    expect(spans.find(({ op }) => op === 'email')?.description).toBe('smtp')
    expect(fieldsOf(store).filter((field) => field.startsWith('provider|openai'))).not.toEqual([])
    expect(fieldsOf(store).some((field) => field.startsWith('provider|smtp'))).toBe(true)
  })
})

describe('desligado, sorteado ou com o Sentry fora — FR-007', () => {
  it.each([
    ['sem chave', { dsn: undefined }, 'SENTRY_DSN ausente'],
    ['chave dos EUA', { dsn: 'https://abc@o1.ingest.us.sentry.io/1' }, 'Uniao Europeia'],
    [
      'producao sem a politica citar o Sentry',
      { environment: 'production', declaredProcessors: [] },
      'NR-402',
    ],
    ['amostra zero', { tracesSampleRate: '0' }, 'SENTRY_TRACES_SAMPLE_RATE=0'],
    ['amostra invalida', { tracesSampleRate: '10%' }, 'nao e um numero de 0 a 1'],
    ['amostra acima de 1', { tracesSampleRate: '10' }, 'nao e um numero de 0 a 1'],
  ])('%s: nenhum traco, e o tempo de resposta continua', async (_name, change, reason) => {
    const { sentry, store, monitor } = await start(change)
    const timer = monitor.startRequest(REQUEST)
    expect(timer.run(() => queueTrace())).toEqual({})
    timer.finish(200)
    await monitor.close(1_000)

    expect(monitor.tracesOffReason).toContain(reason)
    expect(sentry.envelopes).toHaveLength(0)
    expect(fieldsOf(store)).toHaveLength(1)
  })

  it('sem taxa configurada, uns 10% viram traco e todas entram no p95', async () => {
    const { sentry, store, monitor } = await start({ tracesSampleRate: undefined })
    for (let index = 0; index < 2_000; index += 1) {
      const timer = monitor.startRequest(REQUEST)
      timer.run(() => undefined)
      timer.finish(200)
      /* A fila de envio do SDK tem 64 lugares. */
      if (index % 100 === 0) await wait(1)
    }
    await monitor.close(1_000)

    /* 200 esperados. Fora desta faixa, uma vez em mais de um bilhao. */
    expect(sentry.traces().length).toBeGreaterThan(110)
    expect(sentry.traces().length).toBeLessThan(290)
    const counts = [...store.hashes.values()].flatMap((hash) => Object.values(hash).map(Number))
    expect(counts.reduce((sum, count) => sum + count, 0)).toBe(2_000)
  })

  it.each(['refuses', 'hangs'] as const)('Sentry que %s nao chega a quem mede', async (failure) => {
    const { monitor } = await start({ transport: createBrokenTransport(failure) })
    const timer = monitor.startRequest(REQUEST)
    expect(timer.run(() => 'resposta')).toBe('resposta')
    expect(() => timer.finish(200)).not.toThrow()
    await expect(monitor.close(50)).resolves.toBeUndefined()
  })
})
