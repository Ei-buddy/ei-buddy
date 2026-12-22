import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reviewEvent } from './allowed-event.ts'
import { createClientErrorReporter, type ErrorEvent } from './client.ts'
import { createErrorRelay } from './relay.ts'
import {
  ANY_PERSONAL,
  eventsInEnvelope,
  FAKE_DSN,
  PERSONAL,
  SENTENCE,
} from './test-support/index.ts'

/**
 * Da tela ao Sentry: o que sai do aparelho e o que o nosso servidor repassa —
 * NR-403. A rede e falsa; o envelope e o transporte sao os do SDK.
 */

const REQUEST_ID = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b01'
const COMPANY_ID = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b02'
const USER_ID = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b03'
const COMMIT = '0d7df3840d7df3840d7df3840d7df3840d7df384'

type Sent = { readonly url: string; readonly init: RequestInit }

function fakeSentry(respond: () => Promise<Response> = async () => new Response('{}')) {
  const sent: Sent[] = []
  const relay = createErrorRelay({
    dsn: FAKE_DSN,
    environment: 'staging',
    fetch: (url, init) => {
      sent.push({ url, init })
      return respond()
    },
  })
  return { sent, relay, raw: () => JSON.stringify(sent.map(({ url, init }) => [url, init])) }
}

/** O aparelho e o nosso servidor, com uma rede que se desliga. */
function device({ route = '/vendas/nova' }: { route?: string } = {}) {
  const sentry = fakeSentry()
  const network = { isOnline: true, delivered: [] as string[] }
  const reporter = createClientErrorReporter({
    service: 'mobile',
    release: COMMIT,
    route: () => route,
    ids: () => ({ companyId: COMPANY_ID, userId: USER_ID }),
    deliver: async (event: ErrorEvent) => {
      if (!network.isOnline) throw new TypeError('Network request failed')
      const body = JSON.stringify(event)
      network.delivered.push(body)
      const reviewed = reviewEvent(JSON.parse(body))
      if (reviewed !== undefined) await sentry.relay.send(reviewed)
    },
  })
  const events = () => sentry.sent.flatMap(({ init }) => eventsInEnvelope(String(init.body)))
  return { reporter, network, sentry, events }
}

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-22T12:00:00Z') }))
afterEach(() => vi.useRealTimers())

describe('o que chega ao Sentry', () => {
  it('tela, versao, ids e o codigo que a tela mostra', async () => {
    const { reporter, events } = device()
    const code = reporter.capture(new TypeError("Cannot read property 'x' of undefined"))
    await reporter.flush(1_000)

    expect(events()).toHaveLength(1)
    expect(events()[0]).toMatchObject({
      event_id: code,
      release: COMMIT,
      environment: 'staging',
      transaction: '/vendas/nova',
      tags: { service: 'mobile', route: '/vendas/nova', companyId: COMPANY_ID },
      user: { id: USER_ID },
      exception: {
        values: [{ type: 'TypeError', value: 'Cannot read properties of undefined' }],
      },
    })
    expect(events()[0]?.exception.values[0]?.stacktrace?.frames.at(-1)?.filename).toBe(
      'packages/observability/src/client.test.ts',
    )
  })

  it.each<[string, unknown]>([
    ['na mensagem', new Error(SENTENCE)],
    ['na causa', new Error('x', { cause: new Error(SENTENCE) })],
    ['num texto lancado', SENTENCE],
    ['num objeto lancado', { ...PERSONAL }],
    ['em campo solto', Object.assign(new Error('x'), { customer: PERSONAL, digest: SENTENCE })],
    ['no requestId', Object.assign(new Error('x'), { requestId: PERSONAL.cpf })],
    [
      'no JSON que nao abriu',
      new SyntaxError(`Unexpected token 'M', "${SENTENCE}" is not valid JSON`),
    ],
    [
      'no erro de hidratacao do React',
      new Error(
        `Minified React error #418; visit https://react.dev/errors/418?args[]=${PERSONAL.name}`,
      ),
    ],
  ])('dado pessoal %s nao sai do aparelho', async (_where, error) => {
    const { reporter, network, sentry, events } = device()
    reporter.capture(error)
    await reporter.flush(1_000)

    expect(events()).toHaveLength(1)
    expect(network.delivered.join()).not.toMatch(ANY_PERSONAL)
    expect(sentry.raw()).not.toMatch(ANY_PERSONAL)
  })

  it('a rota com dado nao vira rota', async () => {
    const { reporter, sentry, events } = device({ route: `/clientes/${PERSONAL.cpfDigits}` })
    reporter.capture(new Error('x'))
    await reporter.flush(1_000)

    expect(events()[0]?.tags.route).toBeUndefined()
    expect(sentry.raw()).not.toMatch(ANY_PERSONAL)
  })

  it('o numero do erro do React sai, que e o que o explica', async () => {
    const { reporter, events } = device()
    reporter.capture(new Error('Minified React error #418; visit https://react.dev/errors/418'))
    await reporter.flush(1_000)
    expect(events()[0]?.exception.values[0]?.value).toBe('React error #418')
  })
})

describe('ligacao com a api', () => {
  it('a falha recente da api vai junto; a antiga, nao', async () => {
    const { reporter, events } = device()
    reporter.noteFailedRequest(REQUEST_ID)
    reporter.capture(new Error('a'))
    vi.advanceTimersByTime(11_000)
    reporter.capture(new Error('b'))
    await reporter.flush(1_000)

    expect(events().map(({ tags }) => tags.requestId)).toEqual([REQUEST_ID, undefined])
  })
})

describe('repeticao e enxurrada', () => {
  it('o mesmo erro tem um codigo so, e vai uma vez', async () => {
    const { reporter, events } = device()
    const error = new Error('x')
    expect(reporter.capture(error)).toBe(reporter.capture(error))
    await reporter.flush(1_000)
    expect(events()).toHaveLength(1)
  })

  it('tela que quebra em laco para em dez por minuto', async () => {
    const { reporter, events } = device()
    for (let count = 0; count < 50; count += 1) reporter.capture(new Error('x'))
    await reporter.flush(1_000)
    expect(events()).toHaveLength(10)

    vi.advanceTimersByTime(60_000)
    reporter.capture(new Error('x'))
    await reporter.flush(1_000)
    expect(events()).toHaveLength(11)
  })
})

describe('sem internet', () => {
  it('espera em memoria, com teto, e vai quando a rede volta', async () => {
    const { reporter, network, events } = device()
    network.isOnline = false
    const codes: string[] = []
    for (let minute = 0; minute < 3; minute += 1) {
      for (let count = 0; count < 5; count += 1) codes.push(reporter.capture(new Error('x')))
      vi.advanceTimersByTime(60_000)
    }
    await reporter.flush(1_000)
    expect(events()).toHaveLength(0)

    network.isOnline = true
    await reporter.retryPending()
    expect(events().map(({ event_id }) => event_id)).toEqual(codes.slice(0, 10))

    await reporter.retryPending()
    expect(events()).toHaveLength(10)
  })

  it('rede que segue fora nao perde nem repete', async () => {
    const { reporter, network, events } = device()
    network.isOnline = false
    reporter.capture(new Error('x'))
    await reporter.flush(1_000)
    await reporter.retryPending()
    network.isOnline = true
    await reporter.retryPending()
    expect(events()).toHaveLength(1)
  })

  it('nada trava quando o envio nunca responde', async () => {
    const reporter = createClientErrorReporter({
      service: 'mobile',
      route: () => '/caixa',
      deliver: () => new Promise(() => undefined),
    })
    const start = performance.now()
    expect(reporter.capture(new Error('x'))).toMatch(/^[0-9a-f]{32}$/)
    await reporter.flush(20)
    expect(performance.now() - start).toBeLessThan(1_000)
  })

  it('erro que nao da para ler ainda devolve um codigo', () => {
    const hostile = new Error('x')
    Object.defineProperty(hostile, 'message', {
      get: () => {
        throw new Error(SENTENCE)
      },
    })
    const { reporter, network } = device()
    expect(reporter.capture(hostile)).toMatch(/^[0-9a-f]{32}$/)
    expect(network.delivered).toHaveLength(0)
  })
})
