import { describe, expect, it } from 'vitest'
import { reviewEvent } from './allowed-event.ts'
import { createErrorRelay, type ErrorRelayConfig } from './relay.ts'
import {
  ANY_PERSONAL,
  eventsInEnvelope,
  FAKE_DSN,
  PERSONAL,
  SENTENCE,
} from './test-support/index.ts'

/** A rota e publica: o que chega nela pode ter sido escrito por qualquer um. */

const USER_ID = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b03'

const VALID = {
  event_id: '0123456789abcdef0123456789abcdef',
  timestamp: 1_766_404_800,
  platform: 'javascript',
  level: 'error',
  tags: { service: 'web', route: '/app/clientes/:id' },
  exception: { values: [{ type: 'TypeError', value: 'Value is not a function' }] },
}

function relayWith(change: Partial<ErrorRelayConfig> = {}, respond = async () => new Response()) {
  const sent: { url: string; init: RequestInit }[] = []
  const relay = createErrorRelay({
    dsn: FAKE_DSN,
    environment: 'staging',
    fetch: (url, init) => {
      sent.push({ url, init })
      return respond()
    },
    ...change,
  })
  return { relay, sent }
}

const review = (change: object) => reviewEvent({ ...VALID, ...change })

describe('evento que veio de fora', () => {
  it('o nosso passa inteiro', () => {
    expect(review({})).toMatchObject(VALID)
  })

  it.each([
    ['campo a mais', { request: { url: SENTENCE }, breadcrumbs: [SENTENCE], extra: PERSONAL }],
    ['usuario com nome', { user: { id: USER_ID, email: PERSONAL.email, ip_address: '10.0.0.1' } }],
    ['etiqueta a mais', { tags: { ...VALID.tags, title: SENTENCE, button: PERSONAL.name } }],
    ['etiqueta fora do formato', { tags: { service: 'web', route: `/x/${PERSONAL.cpfDigits}` } }],
    ['versao', { release: SENTENCE, environment: PERSONAL.name }],
    [
      'quadro do stack',
      {
        exception: {
          values: [
            {
              ...VALID.exception.values[0],
              stacktrace: {
                frames: [
                  { filename: `C:/Users/Maria/${PERSONAL.name}.js`, function: SENTENCE },
                  {
                    filename: 'app:///_next/static/chunks/0a.js',
                    function: SENTENCE,
                    vars: PERSONAL,
                    context_line: SENTENCE,
                  },
                ],
              },
            },
          ],
        },
      },
    ],
  ])('%s: segue sem o que nao e permitido', (_name, change) => {
    const reviewed = review(change)
    expect(reviewed).toBeDefined()
    expect(JSON.stringify(reviewed)).not.toMatch(ANY_PERSONAL)
    expect(JSON.stringify(reviewed)).not.toContain('10.0.0.1')
  })

  it.each([
    ['nada', undefined],
    ['texto', SENTENCE],
    ['lista', []],
    ['sem erro', { ...VALID, exception: { values: [] } }],
    ['mensagem livre', { ...VALID, exception: { values: [{ type: 'Error', value: SENTENCE }] } }],
    ['classe com nome', { ...VALID, exception: { values: [{ type: SENTENCE, value: 'x' }] } }],
    ['erro que nao e objeto', { ...VALID, exception: { values: [null, 1] } }],
  ])('%s: nao segue', (_name, input) => {
    expect(reviewEvent(input)).toBeUndefined()
  })
})

describe('o pedido ao Sentry', () => {
  it('destino fixo, sem cabecalho a mais e com o IP desligado', async () => {
    const { relay, sent } = relayWith()
    await relay.send(reviewEvent(VALID)!)

    expect(sent).toHaveLength(1)
    const [{ url, init }] = sent as [(typeof sent)[number]]
    expect(new URL(url).host).toBe('o1.ingest.de.sentry.io')
    expect(init.headers).toEqual({ 'content-type': 'application/x-sentry-envelope' })
    expect(String(init.body)).toContain('"infer_ip":"never"')
    expect(eventsInEnvelope(String(init.body))[0]).toMatchObject({
      event_id: VALID.event_id,
      environment: 'staging',
    })
  })

  it('quem manda no ambiente e o servidor', async () => {
    const { relay, sent } = relayWith()
    await relay.send(reviewEvent({ ...VALID, environment: 'development' })!)
    expect(eventsInEnvelope(String(sent[0]?.init.body))[0]?.environment).toBe('staging')
  })

  it.each([
    ['fora do ar', () => Promise.reject(new Error('ECONNREFUSED'))],
    ['com erro', async () => new Response(null, { status: 500 })],
  ])('Sentry %s nao vira erro nosso', async (_name, respond) => {
    const { relay } = relayWith({}, respond)
    await expect(relay.send(reviewEvent(VALID)!)).resolves.toBeUndefined()
  })

  it('cota esgotada: para de enviar', async () => {
    const { relay, sent } = relayWith(
      {},
      async () => new Response(null, { status: 429, headers: { 'retry-after': '60' } }),
    )
    await relay.send(reviewEvent(VALID)!)
    await relay.send(reviewEvent(VALID)!)
    expect(sent).toHaveLength(1)
  })
})

describe('desligado', () => {
  it.each<[string, Partial<ErrorRelayConfig>, string]>([
    ['sem chave', { dsn: undefined }, 'SENTRY_DSN ausente'],
    ['fora da Uniao Europeia', { dsn: 'https://abc@o1.ingest.us.sentry.io/1' }, 'Uniao Europeia'],
    ['politica sem o Sentry', { environment: 'production', declaredProcessors: [] }, 'NR-302'],
    ['ambiente que nao existe', { environment: 'prd', declaredProcessors: [] }, 'NR-302'],
  ])('%s: nao envia, e diz por que', async (_name, change, reason) => {
    const { relay, sent } = relayWith(change)
    await relay.send(reviewEvent(VALID)!)
    expect(relay.offReason).toContain(reason)
    expect(sent).toHaveLength(0)
  })
})
