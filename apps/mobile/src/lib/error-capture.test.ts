import { reviewEvent } from '@na-regua/observability'
import { createErrorRelay } from '@na-regua/observability/relay'
import {
  ANY_PERSONAL,
  eventsInEnvelope,
  FAKE_DSN,
  PERSONAL,
  SENTENCE,
} from '@na-regua/observability/test-support'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * O erro do app, do aparelho ao Sentry, com e sem internet — NR-303.
 *
 * So a rede e falsa. O que o app manda passa pela mesma conferencia do servidor e
 * pelo envelope do SDK, e tudo o que sairia e varrido.
 */

const disk = vi.hoisted(() => ({ writes: [] as string[], data: new Map<string, string>() }))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (key: string) => disk.data.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      disk.writes.push(key)
      disk.data.set(key, value)
    },
    removeItem: async (key: string) => void disk.data.delete(key),
  },
}))
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  getItemAsync: async () => null,
  setItemAsync: async () => undefined,
  deleteItemAsync: async () => undefined,
}))

const REQUEST_ID = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b01'
const COMPANY_ID = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b02'
const OTHER_COMPANY_ID = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b04'
const USER_ID = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b03'
const COMMIT = '0d7df3840d7df3840d7df3840d7df3840d7df384'
const SITE = 'https://site.test'
const API = 'https://api.test'

type Handler = (error: unknown, isFatal?: boolean) => void

let isOnline: boolean
/** Os pedidos que chegaram a rede, na ordem. */
let requests: string[]
let toSentry: string[]
let envelopes: string[]
let apiResponse: () => Response
let globalHandler: Handler
let onUnhandled: ((id: number, error: unknown) => void) | undefined

async function fakeNetwork(url: string, init: RequestInit = {}): Promise<Response> {
  if (!isOnline) throw new TypeError('Network request failed')
  requests.push(url)
  if (url.startsWith(API)) return apiResponse()

  toSentry.push(JSON.stringify([url, init]))
  const relay = createErrorRelay({
    dsn: FAKE_DSN,
    environment: 'staging',
    fetch: async (_url, sent) => {
      toSentry.push(JSON.stringify([_url, sent]))
      envelopes.push(String(sent.body))
      return new Response('{}')
    },
  })
  const event = reviewEvent(JSON.parse(String(init.body)))
  if (event !== undefined) await relay.send(event)
  return new Response(null, { status: 204 })
}

const events = () => envelopes.flatMap(eventsInEnvelope)
const sent = (count: number) => vi.waitFor(() => expect(envelopes).toHaveLength(count))
const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

async function openApp() {
  const capture = await import('./error-capture')
  capture.startErrorCapture()
  return { ...capture, ...(await import('./session')), ...(await import('./api')) }
}

const session = {
  userId: USER_ID,
  nome: PERSONAL.name,
  empresa: `Loja da ${PERSONAL.name}`,
  empresaId: COMPANY_ID,
  lojas: [],
}

beforeEach(() => {
  vi.resetModules()
  isOnline = true
  requests = []
  toSentry = []
  envelopes = []
  disk.writes = []
  disk.data.clear()
  apiResponse = () => Response.json({})
  globalHandler = vi.fn<Handler>()
  onUnhandled = undefined
  vi.stubEnv('EXPO_PUBLIC_RELEASE', COMMIT)
  vi.stubEnv('EXPO_PUBLIC_WEB_URL', SITE)
  vi.stubEnv('EXPO_PUBLIC_API_URL', API)
  vi.stubGlobal('fetch', fakeNetwork)
  vi.stubGlobal('ErrorUtils', {
    getGlobalHandler: () => globalHandler,
    setGlobalHandler: (handler: Handler) => {
      globalHandler = handler
    },
  })
  vi.stubGlobal('HermesInternal', {
    enablePromiseRejectionTracker: (options: { onUnhandled: typeof onUnhandled }) => {
      onUnhandled = options.onUnhandled
    },
  })
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('o que chega ao Sentry', () => {
  it('tela, versao, ids da sessao e o codigo devolvido', async () => {
    const app = await openApp()
    await app.abrirSessao(session, 'token-secreto')
    app.setCurrentScreen(['(app)', 'vendas', '[id]'])
    const code = app.captureScreenError(new TypeError('undefined is not a function'))
    await sent(1)

    expect(events()[0]).toMatchObject({
      event_id: code,
      release: COMMIT,
      transaction: '/vendas/:id',
      tags: { service: 'mobile', route: '/vendas/:id', companyId: COMPANY_ID },
      user: { id: USER_ID },
    })
    expect(toSentry.join()).not.toMatch(ANY_PERSONAL)
    expect(toSentry.join()).not.toContain('token-secreto')
  })

  it('trocar de loja troca o id; sair ou nunca ter entrado nao identifica ninguem', async () => {
    const app = await openApp()
    app.captureScreenError(new Error('antes do login'))
    await sent(1)
    await app.abrirSessao(session, 'token')
    await app.atualizarEmpresaAtiva(OTHER_COMPANY_ID, 'Outra')
    app.captureScreenError(new Error('dentro'))
    await sent(2)
    await app.encerrarSessao()
    app.captureScreenError(new Error('depois de sair'))
    await sent(3)

    expect(events().map(({ tags, user }) => [tags.companyId, user?.id])).toEqual([
      [undefined, undefined],
      [OTHER_COMPANY_ID, USER_ID],
      [undefined, undefined],
    ])
  })

  it('app reaberto com a sessao guardada volta a identificar', async () => {
    disk.data.set('eibuddy:perfil', JSON.stringify(session))
    const app = await openApp()
    await app.lerSessao()
    app.captureScreenError(new Error('x'))
    await sent(1)
    expect(events()[0]?.user).toEqual({ id: USER_ID })
  })

  it.each<[string, () => unknown]>([
    ['na mensagem', () => new Error(SENTENCE)],
    ['na causa', () => new Error('x', { cause: new Error(SENTENCE) })],
    ['no texto do botao tocado', () => new Error(`toque em "Excluir ${PERSONAL.name}"`)],
    ['num objeto lancado', () => ({ ...PERSONAL })],
  ])('dado pessoal %s nao sai do aparelho', async (_where, create) => {
    await openApp()
    onUnhandled?.(1, create())
    await sent(1)
    expect(toSentry.join()).not.toMatch(ANY_PERSONAL)
  })

  it('o erro da api leva o requestId, e nao o texto dela', async () => {
    const app = await openApp()
    apiResponse = () =>
      Response.json({ error: { message: SENTENCE }, requestId: REQUEST_ID }, { status: 500 })
    const answer = await app.chamarApi('/sales')
    app.captureScreenError(new Error(answer.ok ? 'x' : answer.message))
    await sent(1)

    expect(events()[0]?.tags.requestId).toBe(REQUEST_ID)
    expect(toSentry.join()).not.toMatch(ANY_PERSONAL)
  })
})

describe('app que vai fechar', () => {
  it('envia como fatal e so entao entrega ao tratamento de antes', async () => {
    const previous = globalHandler
    await openApp()
    const error = new Error('x')
    globalHandler(error, true)
    expect(previous).not.toHaveBeenCalled()

    await vi.waitFor(() => expect(previous).toHaveBeenCalledWith(error, true))
    expect(events()[0]?.level).toBe('fatal')
  })

  it('rede que nunca responde nao segura o app', async () => {
    vi.stubGlobal('fetch', () => new Promise(() => undefined))
    const previous = globalHandler
    await openApp()
    const start = performance.now()
    globalHandler(new Error('x'), true)
    await vi.waitFor(() => expect(previous).toHaveBeenCalled(), { timeout: 3_000 })
    expect(performance.now() - start).toBeLessThan(2_500)
  })
})

describe('sem internet', () => {
  it('a venda responde na hora, e o erro espera em memoria, sem tocar no disco', async () => {
    const app = await openApp()
    isOnline = false
    app.captureScreenError(new Error('x'))
    const sale = { itens: [{ produto: 'x', quantidade: 2 }] }
    const answer = await app.chamarApi('/sales', { method: 'POST', body: sale })

    /* A tela recebe o aviso e continua com o que a pessoa digitou. */
    expect(answer).toMatchObject({ ok: false, code: 'OFFLINE' })
    expect(sale).toEqual({ itens: [{ produto: 'x', quantidade: 2 }] })
    expect(disk.writes).toEqual([])
  })

  it('quando a rede volta, a venda vai primeiro e o erro depois', async () => {
    const app = await openApp()
    isOnline = false
    const code = app.captureScreenError(new Error('x'))
    await settle()

    isOnline = true
    await app.chamarApi('/sales', { method: 'POST', body: {} })
    await sent(1)
    expect(requests).toEqual([`${API}/sales`, `${SITE}/api/erros`])
    expect(events()[0]?.event_id).toBe(code)
  })
})

describe('pacote sem versao', () => {
  it('nao envia nem troca o tratamento de erro do aparelho', async () => {
    vi.stubEnv('EXPO_PUBLIC_RELEASE', '')
    const previous = globalHandler
    const app = await openApp()
    expect(app.captureScreenError(new Error('x'))).toMatch(/^[0-9a-f]{32}$/)
    await settle()

    expect(globalHandler).toBe(previous)
    expect(onUnhandled).toBeUndefined()
    expect(requests).toEqual([])
  })
})
