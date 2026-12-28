import {
  ANY_PERSONAL,
  eventsInEnvelope,
  FAKE_DSN,
  PERSONAL,
  SENTENCE,
} from '@na-regua/observability/test-support'
import { NextRequest } from 'next/server'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * O caminho inteiro do erro do site: a pagina, a nossa rota e o Sentry — NR-403.
 *
 * So a rede e falsa. O que o navegador mandaria entra na rota de verdade, e o que
 * sairia para o Sentry (endereco, cabecalho e envelope do SDK) e varrido inteiro.
 */

const REQUEST_ID = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b01'
const COMPANY_ID = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b02'
const USER_ID = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b03'
const COMMIT = '0d7df3840d7df3840d7df3840d7df3840d7df384'
const VISITOR_IP = '203.0.113.7'
const SESSION = 'sessao-secreta'
const SITE = 'https://exemplo.test'

type Capture = typeof import('./error-capture')

/** O que saiu para o Sentry, cru. */
let toSentry: string[]
let envelopes: string[]
let isOnline: boolean
let cookie: string | undefined
let api: (path: string) => Response
let page: EventTarget
let storageWrites: string[]

/** A nossa rota, com os cabecalhos que o navegador e o Caddy poem. */
async function ourServer(path: string, init: RequestInit = {}): Promise<Response> {
  if (!isOnline) throw new TypeError('Failed to fetch')
  const { GET, POST } = await import('../app/api/erros/route')
  if (init.method !== 'POST') return GET()
  const headers = new Headers(init.headers)
  headers.set('x-forwarded-for', `${PERSONAL.name}, ${VISITOR_IP}`)
  headers.set('user-agent', 'Navegador da Maria')
  headers.set('referer', location.href)
  if (cookie !== undefined) headers.set('cookie', cookie)
  return POST(new NextRequest(`${SITE}${path}`, { method: 'POST', headers, body: init.body }))
}

async function fakeNetwork(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = String(input)
  if (url.startsWith('/')) return ourServer(url, init)
  if (url.startsWith('http://api.local')) return api(new URL(url).pathname)
  toSentry.push(JSON.stringify([url, init]))
  envelopes.push(String(init?.body))
  return new Response('{}')
}

function recordingStorage() {
  const write = (key: string) => void storageWrites.push(key)
  return { setItem: write, getItem: () => null, removeItem: write }
}

async function openPage(path: string): Promise<Capture> {
  vi.stubGlobal('location', new URL(path, SITE))
  const capture = await import('./error-capture')
  capture.startErrorCapture()
  page.dispatchEvent(new Event('load'))
  return capture
}

const throwInPage = (type: 'error' | 'unhandledrejection', error: unknown) =>
  page.dispatchEvent(Object.assign(new Event(type), { error, reason: error }))

const events = () => envelopes.flatMap(eventsInEnvelope)
const sentOne = () => vi.waitFor(() => expect(envelopes).toHaveLength(1), { timeout: 4_000 })
/** Tempo para o que NAO deveria sair ter saido. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 30))

/* A primeira carga da rota leva mais de um segundo em maquina lenta, e o teste
   que a pagasse estouraria e deixaria o envio dele para o seguinte. */
beforeAll(async () => {
  await import('../app/api/erros/route')
}, 30_000)

beforeEach(() => {
  vi.resetModules()
  toSentry = []
  envelopes = []
  storageWrites = []
  isOnline = true
  cookie = undefined
  api = () => new Response(null, { status: 401 })
  page = new EventTarget()
  vi.stubEnv('API_URL', 'http://api.local')
  vi.stubEnv('SENTRY_DSN', FAKE_DSN)
  vi.stubEnv('SENTRY_ENVIRONMENT', 'staging')
  vi.stubEnv('DEPLOY_TAG', COMMIT)
  vi.stubGlobal('fetch', fakeNetwork)
  vi.stubGlobal('window', page)
  vi.stubGlobal('localStorage', recordingStorage())
  vi.stubGlobal('sessionStorage', recordingStorage())
  vi.stubGlobal('document', {
    title: `Cliente ${SENTENCE}`,
    activeElement: { textContent: `Excluir ${PERSONAL.name}` },
    get cookie() {
      return ''
    },
    set cookie(text: string) {
      storageWrites.push(text)
    },
  })
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('erro no navegador', () => {
  it('na troca de tela, leva a que quebrou, e nao a que ainda esta no endereco', async () => {
    const { captureScreenError } = await openPage('/app/suporte')
    captureScreenError(new Error('x'), `/app/clientes/${USER_ID}`)
    await sentOne()
    captureScreenError(new Error('y'))
    await vi.waitFor(() => expect(envelopes).toHaveLength(2))

    expect(events().map(({ transaction }) => transaction)).toEqual([
      '/app/clientes/:id',
      '/app/suporte',
    ])
  })

  it('chega com a tela, a versao e os ids da sessao', async () => {
    cookie = `outro=1; nr_session=${SESSION}`
    api = () => Response.json({ userId: USER_ID, activeCompanyId: COMPANY_ID, role: 'owner' })
    const { captureScreenError } = await openPage(`/app/clientes/${USER_ID}?busca=maria`)
    const code = captureScreenError(new TypeError('x is not a function'))
    await sentOne()

    expect(events()[0]).toMatchObject({
      event_id: code,
      release: COMMIT,
      environment: 'staging',
      transaction: '/app/clientes/:id',
      tags: { service: 'web', route: '/app/clientes/:id', companyId: COMPANY_ID },
      user: { id: USER_ID },
    })
    expect(toSentry.join()).not.toContain(SESSION)
  })

  it('antes do login nao identifica ninguem', async () => {
    await openPage('/login')
    throwInPage('error', new Error('x'))
    await sentOne()

    expect(events()[0]?.tags).toEqual({ service: 'web', route: '/login' })
    expect(events()[0]?.user).toBeUndefined()
  })

  it('a pagina nao escolhe em nome de quem o erro vai', async () => {
    await openPage('/login')
    await ourServer('/api/erros', {
      method: 'POST',
      body: JSON.stringify({
        level: 'error',
        tags: { service: 'web', companyId: COMPANY_ID },
        user: { id: USER_ID },
        exception: { values: [{ type: 'Error', value: 'Invalid JSON' }] },
      }),
    })
    expect(envelopes).toHaveLength(1)
    expect(toSentry.join()).not.toContain(USER_ID)
    expect(toSentry.join()).not.toContain(COMPANY_ID)
  })

  it.each<[string, () => unknown]>([
    ['na mensagem', () => new Error(SENTENCE)],
    ['na causa', () => new Error('x', { cause: new Error(SENTENCE) })],
    ['no endereco da pagina', () => new Error(`falhou em ${location.href}`)],
    ['no titulo da pagina', () => new Error(`falhou em ${document.title}`)],
    ['no texto do botao', () => new Error(`clique em ${document.activeElement?.textContent}`)],
    ['num texto lancado', () => SENTENCE],
    ['num objeto lancado', () => ({ ...PERSONAL })],
  ])('dado pessoal %s nao sai', async (_where, create) => {
    await openPage(`/app/clientes/${PERSONAL.cpfDigits}?busca=${encodeURIComponent(SENTENCE)}`)
    throwInPage('unhandledrejection', create())
    await sentOne()

    expect(toSentry.join()).not.toMatch(ANY_PERSONAL)
    expect(toSentry.join()).not.toContain(VISITOR_IP)
  })

  it('a falha da api liga a tela ao log do servidor, sem o texto dela', async () => {
    await openPage('/app/vendas/nova')
    const network = vi.fn(async (input: string, init?: RequestInit) =>
      input === '/api/vendas'
        ? Response.json({ error: { message: SENTENCE }, requestId: REQUEST_ID }, { status: 500 })
        : fakeNetwork(input, init),
    )
    vi.stubGlobal('fetch', network)
    const { pedir } = await import('./http')
    const result = await pedir('/api/vendas')
    throwInPage('error', new Error(result.ok ? 'x' : result.erro))
    await sentOne()

    expect(events()[0]?.tags.requestId).toBe(REQUEST_ID)
    expect(toSentry.join()).not.toMatch(ANY_PERSONAL)
  })
})

describe('o que nao e erro nosso', () => {
  it.each<[string, unknown]>([
    ['aviso sem erro junto', null],
    ['pedido cancelado', new DOMException('cancelado', 'AbortError')],
    [
      'extensao do navegador',
      Object.assign(new Error('x'), {
        stack: 'Error: x\n    at f (chrome-extension://a/b.js:1:1)',
      }),
    ],
  ])('%s nao vai', async (_name, error) => {
    await openPage('/login')
    throwInPage('error', error)
    await settle()
    expect(envelopes).toHaveLength(0)
  })
})

describe('rede e armazenamento', () => {
  it('sem rede espera em memoria, e vai quando ela volta', async () => {
    isOnline = false
    const { captureScreenError } = await openPage('/app/caixa')
    const code = captureScreenError(new Error('x'))
    await settle()
    expect(envelopes).toHaveLength(0)

    isOnline = true
    page.dispatchEvent(new Event('online'))
    await sentOne()
    expect(events()[0]?.event_id).toBe(code)
    expect(storageWrites).toEqual([])
  })

  it('desligado no servidor, a pagina nao envia nada', async () => {
    vi.stubEnv('SENTRY_DSN', '')
    await openPage('/login')
    throwInPage('error', new Error('x'))
    await settle()
    expect(envelopes).toHaveLength(0)
  })
})

describe('erro no servidor do Next', () => {
  const request = {
    method: 'GET',
    path: `/app/clientes/${PERSONAL.cpfDigits}?busca=maria`,
    headers: { cookie: `nr_session=${SESSION}`, 'x-forwarded-for': VISITOR_IP },
  }

  it('chega com a rota modelo, o digest e os ids, e sem o pedido', async () => {
    vi.stubEnv('NEXT_RUNTIME', 'nodejs')
    api = () => Response.json({ userId: USER_ID, activeCompanyId: COMPANY_ID, role: 'owner' })
    const { onRequestError } = await import('../instrumentation')
    const error = Object.assign(new Error(SENTENCE), { digest: '3141592653' })
    await onRequestError(error, request, {
      routerKind: 'App Router',
      routePath: '/app/clientes/[id]/page',
      routeType: 'render',
      renderSource: 'react-server-components',
      revalidateReason: undefined,
    })

    expect(events()[0]).toMatchObject({
      release: COMMIT,
      transaction: 'GET /app/clientes/:id',
      tags: { service: 'web', digest: '3141592653', companyId: COMPANY_ID },
      user: { id: USER_ID },
    })
    expect(toSentry.join()).not.toMatch(ANY_PERSONAL)
    expect(toSentry.join()).not.toContain(SESSION)
    expect(toSentry.join()).not.toContain(VISITOR_IP)
  })

  it('resposta da api que nao e JSON leva o requestId, e nao o trecho dela', async () => {
    const { chamarApi } = await import('./api-server')
    const { reportServerError } = await import('./error-report-server')
    api = () => new Response(SENTENCE, { headers: { 'x-request-id': REQUEST_ID } })
    const error = await chamarApi('/customers').catch((thrown: unknown) => thrown)
    await reportServerError(error, { method: 'GET', headers: {} }, { routePath: '/app/clientes' })

    expect(events()[0]?.tags.requestId).toBe(REQUEST_ID)
    expect(events()[0]?.exception.values[0]).toMatchObject({
      type: 'SyntaxError',
      value: 'Invalid JSON',
    })
    expect(toSentry.join()).not.toMatch(ANY_PERSONAL)
  })
})
