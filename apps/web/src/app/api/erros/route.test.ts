import { eventsInEnvelope, FAKE_DSN, SENTENCE } from '@na-regua/observability/test-support'
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** A rota e publica: o que ela aceita, e quanto — NR-403. */

const COMPANY_ID = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b02'
const VALID = {
  level: 'error',
  tags: { service: 'mobile', route: '/caixa', companyId: COMPANY_ID },
  exception: { values: [{ type: 'TypeError', value: 'Value is not a function' }] },
}

let envelopes: string[]

beforeEach(() => {
  vi.resetModules()
  envelopes = []
  vi.stubEnv('SENTRY_DSN', FAKE_DSN)
  vi.stubEnv('SENTRY_ENVIRONMENT', 'staging')
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    envelopes.push(String(init.body))
    return new Response('{}')
  })
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

async function send(body: BodyInit, headers: Record<string, string> = {}): Promise<Response> {
  const { POST } = await import('./route')
  return POST(new NextRequest('https://exemplo.test/api/erros', { method: 'POST', headers, body }))
}

const from = (address: string) => ({ 'x-forwarded-for': `10.0.0.1, ${address}` })

describe('POST /api/erros', () => {
  it('o evento do app segue com os ids que ele guarda, e a resposta nao traz cookie', async () => {
    const response = await send(JSON.stringify(VALID))
    expect(response.status).toBe(204)
    expect(response.headers.get('set-cookie')).toBeNull()
    expect(eventsInEnvelope(envelopes[0] ?? '')[0]?.tags).toEqual(VALID.tags)
  })

  it.each([
    ['nao e JSON', 'maria'],
    ['vazio', ''],
    ['mensagem livre', JSON.stringify({ ...VALID, exception: { values: [{ type: 'E' }] } })],
    ['de outro servico', JSON.stringify({ ...VALID, tags: { service: 'api' } })],
  ])('%s: 400, e nada segue', async (_name, body) => {
    expect((await send(body)).status).toBe(400)
    expect(envelopes).toHaveLength(0)
  })

  it('grande demais: 413, tambem quando o tamanho declarado mente', async () => {
    const huge = JSON.stringify({ ...VALID, extra: SENTENCE.repeat(2_000) })
    expect((await send(huge)).status).toBe(413)
    expect((await send(huge, { 'content-length': '10' })).status).toBe(413)
    expect(envelopes).toHaveLength(0)
  })

  it('um endereco para em vinte por minuto; o outro continua', async () => {
    const statuses: number[] = []
    for (let count = 0; count < 25; count += 1) {
      statuses.push((await send(JSON.stringify(VALID), from('203.0.113.7'))).status)
    }
    expect(statuses.filter((status) => status === 204)).toHaveLength(20)
    expect(statuses.at(-1)).toBe(429)
    expect((await send(JSON.stringify(VALID), from('203.0.113.8'))).status).toBe(204)
  })

  /* O primeiro da lista e escrito por quem chama: trocar nao pode zerar a conta. */
  it('endereco inventado no cabecalho nao fura o teto', async () => {
    const statuses: number[] = []
    for (let count = 0; count < 25; count += 1) {
      const headers = { 'x-forwarded-for': `10.0.0.${count}, 203.0.113.7` }
      statuses.push((await send(JSON.stringify(VALID), headers)).status)
    }
    expect(statuses.at(-1)).toBe(429)
  })

  it('muitos enderecos juntos param no teto da rota', async () => {
    for (let count = 0; count < 130; count += 1) {
      await send(JSON.stringify(VALID), from(`203.0.${count}.1`))
    }
    expect(envelopes).toHaveLength(120)
  })
})

describe('GET /api/erros', () => {
  it('diz se esta ligado e a versao, e nunca a chave', async () => {
    vi.stubEnv('DEPLOY_TAG', 'abc123')
    const { GET } = await import('./route')
    const text = await GET().text()
    expect(JSON.parse(text)).toEqual({ enabled: true, release: 'abc123' })
    expect(text).not.toContain('sentry.io')
  })

  it('producao com a chave ausente fica desligada', async () => {
    vi.stubEnv('SENTRY_DSN', '')
    vi.stubEnv('SENTRY_ENVIRONMENT', 'production')
    const { GET } = await import('./route')
    expect(await GET().json()).toMatchObject({ enabled: false })
  })
})
