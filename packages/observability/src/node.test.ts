import { EventEmitter } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { hostname } from 'node:os'
import { makeNodeTransport } from '@sentry/node'
import { describe, expect, it, vi } from 'vitest'
import { createErrorReporter, reportCrashes, type ErrorReporterConfig } from './node.ts'
import {
  ANY_PERSONAL,
  createBrokenTransport,
  createCapturingTransport,
  FAKE_DSN,
  PERSONAL,
  SENTENCE,
} from './test-support/index.ts'

/** O que chega ao Sentry, em bytes — spec 014, FR-003 e FR-007. */

const REQUEST_ID = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b01'
const COMPANY_ID = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b02'
const USER_ID = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b03'
const COMMIT = '0d7df3840d7df3840d7df3840d7df3840d7df384'

const DESTINATION = {
  service: 'api',
  dsn: FAKE_DSN,
  environment: 'staging',
  release: COMMIT,
} as const satisfies ErrorReporterConfig

async function send(error: unknown, context = {}) {
  const sentry = createCapturingTransport()
  const { reporter } = await createErrorReporter({ ...DESTINATION, transport: sentry.transport })
  reporter.report(error, context)
  await reporter.flush(1_000)
  return { sentry, event: sentry.events()[0], raw: sentry.envelopes.join('\n') }
}

describe('o que sai', () => {
  it('leva onde aconteceu, a versao e os ids', async () => {
    const { event } = await send(new TypeError('x is not a function'), {
      route: '/customers/:id',
      method: 'POST',
      requestId: REQUEST_ID,
      companyId: COMPANY_ID,
      userId: USER_ID,
    })

    expect(event).toMatchObject({
      level: 'error',
      release: COMMIT,
      environment: 'staging',
      transaction: 'POST /customers/:id',
      tags: {
        service: 'api',
        route: '/customers/:id',
        method: 'POST',
        requestId: REQUEST_ID,
        companyId: COMPANY_ID,
      },
      user: { id: USER_ID },
    })
    expect(event?.exception.values[0]).toMatchObject({
      type: 'TypeError',
      value: 'Value is not a function',
    })
  })

  it('o stack aponta o arquivo a partir da raiz, sem a pasta da maquina', async () => {
    const { event, raw } = await send(new Error('x'))
    const frames = event?.exception.values[0]?.stacktrace?.frames ?? []

    expect(frames.at(-1)?.filename).toBe('packages/observability/src/node.test.ts')
    expect(frames.at(-1)?.lineno).toBeGreaterThan(0)
    expect(raw).not.toContain(process.cwd().replaceAll('\\', '/'))
    expect(raw).not.toContain(JSON.stringify(process.cwd()).slice(1, -1))
  })

  /* Chave nova no evento = decisao nova sobre o que sai. */
  it('so tem estas chaves, e so evento de erro', async () => {
    const { event, raw } = await send(new Error('x'), { route: '/sales', userId: USER_ID })

    expect(Object.keys(event ?? {}).sort()).toEqual([
      'environment',
      'event_id',
      'exception',
      'level',
      'platform',
      'release',
      'sdk',
      'tags',
      'timestamp',
      'transaction',
      'user',
    ])
    const lines = raw.split('\n').map((line) => JSON.parse(line) as Record<string, unknown>)
    expect(lines).toHaveLength(3)
    expect(Object.keys(lines[0] ?? {}).sort()).toEqual(['event_id', 'sdk', 'sent_at'])
    expect(lines[1]?.type).toBe('event')
    expect(raw).not.toMatch(/ip_address|server_name|"auto"|breadcrumbs|request"/)
  })
})

describe('dado pessoal', () => {
  class PostgresError extends Error {}

  it.each<[string, unknown]>([
    ['na mensagem', new Error(`cliente ${SENTENCE} nao encontrado`)],
    ['na causa', new Error('falhou', { cause: new Error(SENTENCE) })],
    ['no nome do erro', Object.assign(new Error('x'), { name: SENTENCE })],
    ['no codigo do erro', Object.assign(new Error('x'), { code: 'MARIA' })],
    ['em campo solto', Object.assign(new Error('x'), { customer: { ...PERSONAL } })],
    ['num objeto lancado', { ...PERSONAL }],
    ['num texto lancado', SENTENCE],
    [
      'em linha da mensagem que imita o stack',
      new Error(`x\n    at ${PERSONAL.name} (/app/apps/api/src/${PERSONAL.cpfDigits}.ts:1:1)\n`),
    ],
    [
      'nessa mesma linha, com a mensagem trocada depois',
      Object.assign(new Error(`x\n    at f (/app/apps/api/src/${PERSONAL.cpfDigits}.ts:1:1)`), {
        message: 'outra',
      }),
    ],
    [
      'na chave que o motor cita',
      new TypeError(`Cannot read properties of undefined (reading '${PERSONAL.name}')`),
    ],
    [
      'no erro do Postgres',
      Object.assign(new PostgresError(`duplicate key (${PERSONAL.email})`), {
        code: '23505',
        detail: `Key (email)=(${PERSONAL.email}) already exists.`,
        where: SENTENCE,
        query: `select '${PERSONAL.name}'`,
        parameters: Object.values(PERSONAL),
        table_name: 'customers',
        constraint_name: 'customers_email_key',
      }),
    ],
    [
      'na resposta do provedor',
      Object.assign(new Error(SENTENCE), {
        provedor: 'asaas',
        operacao: `GET /customers?cpf=${PERSONAL.cpf}`,
        status: 502,
        resposta: SENTENCE,
      }),
    ],
  ])('%s nao sai', async (_where, error) => {
    const { raw, sentry } = await send(error)

    expect(sentry.envelopes).toHaveLength(1)
    expect(raw).not.toMatch(ANY_PERSONAL)
  })

  it('no lugar de um id ou da rota tambem nao sai', async () => {
    const { raw, event } = await send(new Error('x'), {
      route: `/customers/${PERSONAL.cpfDigits}`,
      method: PERSONAL.name,
      queue: PERSONAL.name,
      jobRef: PERSONAL.phone,
      requestId: PERSONAL.cpf,
      companyId: PERSONAL.name,
      userId: PERSONAL.email,
    })

    expect(raw).not.toMatch(ANY_PERSONAL)
    expect(event?.tags).toEqual({ service: 'api' })
  })

  it('do banco sai o codigo e o nome da restricao, que resolvem o chamado', async () => {
    const { event } = await send(
      Object.assign(new PostgresError('x'), {
        code: '23505',
        table_name: 'customers',
        constraint_name: 'customers_email_key',
      }),
    )

    expect(event?.exception.values[0]).toMatchObject({
      type: 'PostgresError',
      value: 'sqlstate=23505 table=customers constraint=customers_email_key',
    })
  })

  it('do provedor sai quem foi e o status', async () => {
    const { event } = await send(
      Object.assign(new Error('x'), { provedor: 'focusnfe', status: 502, resposta: SENTENCE }),
    )

    expect(event?.exception.values[0]?.value).toBe('provider=focusnfe status=502')
  })

  it('do modelo de IA sai so o status da resposta', async () => {
    const failed = (statusCode: number) =>
      Object.assign(new Error(SENTENCE), { statusCode, responseBody: SENTENCE })

    const { event, raw } = await send(failed(401))
    expect(event?.exception.values[0]?.value).toBe('code=HTTP_401')
    expect(raw).not.toMatch(ANY_PERSONAL)
    /* Numero que nao e status pode ser um CPF. */
    expect((await send(failed(52998224725))).raw).not.toContain('HTTP_')
  })

  /* Um getter que lanca faria o SDK mandar o erro DELE por fora do filtro. */
  it('erro que nao da para ler nao sai por outro caminho', async () => {
    const hostile = new Error('x')
    Object.defineProperty(hostile, 'code', {
      get: () => {
        throw new Error(SENTENCE)
      },
    })
    const { sentry } = await send(hostile)

    expect(sentry.envelopes.join('')).not.toMatch(ANY_PERSONAL)
  })
})

/* O transporte de verdade, contra um servidor local: o que ele poe no pedido
   HTTP nao passa pelo envelope. */
describe('pela rede', () => {
  it('o pedido inteiro nao leva dado pessoal nem o nome da maquina', async () => {
    const received: string[] = []
    const server = createServer((request, response) => {
      let body = ''
      request.on('data', (chunk: Buffer) => (body += chunk.toString()))
      request.on('end', () => {
        received.push(`${request.url} ${JSON.stringify(request.headers)} ${body}`)
        response.end('{}')
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo

    const { reporter } = await createErrorReporter({
      ...DESTINATION,
      transport: (options) => makeNodeTransport({ ...options, url: `http://127.0.0.1:${port}/` }),
    })
    reporter.report(new Error(SENTENCE), { route: '/sales', requestId: REQUEST_ID })
    await reporter.flush(2_000)
    await new Promise((resolve) => server.close(resolve))

    expect(received).toHaveLength(1)
    expect(received[0]).toContain(REQUEST_ID)
    expect(received[0]).not.toMatch(ANY_PERSONAL)
    expect(received[0]).not.toContain(hostname())
  })
})

describe('Sentry ausente ou com problema — FR-007', () => {
  it.each([
    ['sem chave', { dsn: undefined }, 'SENTRY_DSN ausente'],
    ['chave ilegivel', { dsn: 'nao-e-url' }, 'SENTRY_DSN nao e uma URL'],
    ['sem projeto', { dsn: 'https://abc@o1.ingest.de.sentry.io' }, 'SENTRY_DSN fora do formato'],
    ['regiao dos EUA', { dsn: 'https://abc@o1.ingest.us.sentry.io/1' }, 'Uniao Europeia'],
  ])('%s: nao envia, e diz por que', async (_name, change, reason) => {
    const { transport, envelopes } = createCapturingTransport()
    const reporting = await createErrorReporter({ ...DESTINATION, transport, ...change })
    reporting.reporter.report(new Error('x'))
    await reporting.reporter.flush(100)

    expect(reporting.offReason).toContain(reason)
    expect(envelopes).toHaveLength(0)
  })

  it('producao so liga com a politica citando o Sentry — FR-035', async () => {
    const { transport, envelopes } = createCapturingTransport()
    const production = { ...DESTINATION, environment: 'production', transport }

    const before = await createErrorReporter({ ...production, declaredProcessors: [] })
    before.reporter.report(new Error('x'))
    await before.reporter.flush(100)
    expect(before.offReason).toContain('NR-402')
    expect(envelopes).toHaveLength(0)

    const after = await createErrorReporter({ ...production, declaredProcessors: ['Sentry'] })
    after.reporter.report(new Error('x'))
    await after.reporter.flush(1_000)
    expect(after.offReason).toBeUndefined()
    expect(envelopes).toHaveLength(1)
  })

  it.each([
    ['recusa a conexao', 'refuses'],
    ['nunca responde', 'hangs'],
  ] as const)('quando ele %s, quem reporta nao percebe', async (_name, failure) => {
    const { reporter } = await createErrorReporter({
      ...DESTINATION,
      transport: createBrokenTransport(failure),
    })
    const start = performance.now()

    expect(() => reporter.report(new Error('x'))).not.toThrow()
    expect(performance.now() - start).toBeLessThan(200)
    await expect(reporter.flush(50)).resolves.toBeUndefined()
  })
})

describe('processo que cai', () => {
  function fakeProcess() {
    const emitter = new EventEmitter()
    const exit = vi.fn<(code: number) => void>()
    return { emitter, exit, target: { on: emitter.on.bind(emitter), exit } }
  }

  it('envia o erro como fatal, registra no log e encerra com 1', async () => {
    const sentry = createCapturingTransport()
    const reporting = await createErrorReporter({ ...DESTINATION, transport: sentry.transport })
    const { emitter, exit, target } = fakeProcess()
    const logged: unknown[] = []
    reportCrashes(reporting, (error) => logged.push(error), target)

    const error = new Error(SENTENCE)
    emitter.emit('uncaughtException', error)

    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1))
    expect(logged).toEqual([error])
    expect(sentry.events()[0]).toMatchObject({ level: 'fatal', tags: { service: 'api' } })
    expect(sentry.envelopes.join('')).not.toMatch(ANY_PERSONAL)
  })

  it('sem envio ligado, o Node continua cuidando da queda como hoje', async () => {
    const reporting = await createErrorReporter({ ...DESTINATION, dsn: undefined })
    const { emitter, target } = fakeProcess()
    reportCrashes(reporting, () => undefined, target)

    expect(emitter.listenerCount('uncaughtException')).toBe(0)
  })
})
