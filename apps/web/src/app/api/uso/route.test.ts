import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** O que a rota publica de uso aceita, e quanto — NR-413. */

const EVENT = { name: 'sale_started', platform: 'web', screen: '/app/vendas/nova' }
const BATCH = JSON.stringify({ events: [EVENT] })

let toApi: { url: string; init: RequestInit }[]
let apiAnswer: () => Promise<Response>

beforeEach(() => {
  vi.resetModules()
  toApi = []
  apiAnswer = async () => Response.json({ accepted: 1, rejected: [] }, { status: 202 })
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    toApi.push({ url, init })
    return apiAnswer()
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

type Sending = { readonly address?: string; readonly headers?: Record<string, string> }

async function send(
  route: 'uso' | 'uso/anonimo',
  body: string,
  { address = '203.0.113.7', headers = { cookie: 'nr_session=sessao-secreta' } }: Sending = {},
): Promise<Response> {
  const { POST } = route === 'uso' ? await import('./route') : await import('./anonimo/route')
  return POST(
    new NextRequest(`https://exemplo.test/api/${route}`, {
      method: 'POST',
      headers: { 'x-forwarded-for': `10.0.0.1, ${address}`, ...headers },
      body,
    }),
  )
}

describe('POST /api/uso', () => {
  it('segue com a sessao, sem o endereco de quem usa, e sem gravar cookie', async () => {
    const response = await send('uso', BATCH)
    expect(response.status).toBe(204)
    expect(response.headers.get('set-cookie')).toBeNull()
    expect(toApi).toHaveLength(1)
    expect(toApi[0]!.init.body).toBe(BATCH)
    expect(JSON.stringify(toApi)).not.toContain('203.0.113.7')
  })

  it('sem sessao nada segue', async () => {
    expect((await send('uso', BATCH, { headers: {} })).status).toBe(204)
    expect(toApi).toEqual([])
  })

  it.each([
    ['api fora do ar', async () => Promise.reject(new TypeError('fetch failed'))],
    ['sessao vencida', async () => Response.json({ error: { code: 'X' } }, { status: 401 })],
    ['taxa da api estourada', async () => Response.json({}, { status: 429 })],
    ['resposta cortada no meio', async () => new Response('{"accep', { status: 202 })],
  ])('%s: a pagina recebe o mesmo 204, e uma tentativa so foi feita', async (_name, answer) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    apiAnswer = answer
    expect((await send('uso', BATCH)).status).toBe(204)
    expect(toApi).toHaveLength(1)
  })

  it('grande demais ou ilegivel nao chega a api', async () => {
    expect((await send('uso', JSON.stringify({ events: ['x'.repeat(9_000)] }))).status).toBe(413)
    expect((await send('uso', 'maria')).status).toBe(400)
    expect(toApi).toEqual([])
  })

  it('um endereco para no teto, e o outro continua', async () => {
    for (let i = 0; i < 120; i += 1) await send('uso', BATCH)
    expect((await send('uso', BATCH)).status).toBe(429)
    expect((await send('uso', BATCH, { address: '203.0.113.8' })).status).toBe(204)
  })
})

describe('POST /api/uso/anonimo', () => {
  const STARTED = JSON.stringify({ ...EVENT, name: 'signup_started', screen: '/criar-conta' })

  /* Como a rota de verdade responde: aceito, sem corpo. */
  beforeEach(() => {
    apiAnswer = async () => new Response(null, { status: 202 })
  })

  it('segue sem a sessao do navegador', async () => {
    expect((await send('uso/anonimo', STARTED)).status).toBe(204)
    expect(toApi).toHaveLength(1)
    expect(JSON.stringify(toApi)).not.toContain('sessao-secreta')
  })

  it('uma pessoa so nao gasta a cota que a api da ao site inteiro', async () => {
    const statuses: number[] = []
    for (let i = 0; i < 5; i += 1) statuses.push((await send('uso/anonimo', STARTED)).status)
    expect(statuses).toEqual([204, 204, 204, 429, 429])
    expect((await send('uso/anonimo', STARTED, { address: '203.0.113.8' })).status).toBe(204)
  })
})
