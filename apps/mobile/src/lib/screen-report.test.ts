import { openTicketInputSchema } from '@na-regua/contracts'
import { ANY_PERSONAL, PERSONAL, SENTENCE } from '@na-regua/observability/test-support'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * O aviso ao suporte, da tela de erro do app ate a api — NR-404.
 *
 * So a rede e falsa. A api de mentira recusa o que o contrato recusaria, e o que
 * ela recebe e varrido inteiro.
 */

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async () => null,
    setItem: async () => undefined,
    removeItem: async () => undefined,
  },
}))
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  getItemAsync: async () => null,
  setItemAsync: async () => undefined,
  deleteItemAsync: async () => undefined,
}))

const COMMIT = '0d7df3840d7df3840d7df3840d7df3840d7df384'
const USER_ID = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b03'
const TOKEN = 'token-secreto'
const API = 'https://api.test'

type Ticket = { readonly protocol: string; readonly subject: string; readonly body: string }

let isOnline: boolean
let tickets: Ticket[]
/** Tudo o que chegou a api, cru: endereco, cabecalhos e corpo. */
let toApi: string[]
let apiFailure: ((init: RequestInit) => Response | Promise<Response>) | undefined

const ticketOutput = ({ protocol, subject }: Ticket) => ({ protocol, subject, status: 'open' })

function openTicket(init: RequestInit): Ticket {
  const { subject, body } = openTicketInputSchema.parse(JSON.parse(String(init.body)))
  const ticket = { protocol: `2026-000${tickets.length + 1}`, subject, body }
  tickets.push(ticket)
  return ticket
}

async function fakeNetwork(url: string, init: RequestInit = {}): Promise<Response> {
  if (!isOnline) throw new TypeError('Network request failed')
  if (!url.startsWith(API)) return new Response(null, { status: 204 })

  toApi.push(JSON.stringify([url, init]))
  if (apiFailure !== undefined) return apiFailure(init)
  const headers = new Headers(init.headers)
  if (headers.get('authorization') !== `Bearer ${TOKEN}`) return new Response('{}', { status: 401 })
  if (init.method !== 'POST') return Response.json({ tickets: tickets.map(ticketOutput) })
  return Response.json(ticketOutput(openTicket(init)), { status: 201 })
}

/** Uma tela que quebrou, com dado de gente na sessao e no erro. */
async function brokenScreen({ isSignedIn = true } = {}) {
  const { captureScreenFailure, setCurrentScreen } = await import('./error-capture')
  const session = await import('./session')
  const { reportScreen } = await import('./screen-report')
  if (isSignedIn) {
    const nome = PERSONAL.name
    await session.abrirSessao(
      { userId: USER_ID, nome, empresa: `Loja da ${nome}`, empresaId: null, lojas: [] },
      TOKEN,
    )
  }
  setCurrentScreen(['(app)', 'clientes', '[id]'])
  const failure = captureScreenFailure(new Error(`nao achei ${SENTENCE}`))
  /* A tela de erro toma o lugar do menu, e o expo-router esquece a de dentro. */
  setCurrentScreen(['(app)'])
  return { code: failure.code, session, tapReport: () => reportScreen(failure) }
}

beforeEach(() => {
  vi.resetModules()
  isOnline = true
  tickets = []
  toApi = []
  apiFailure = undefined
  vi.stubEnv('EXPO_PUBLIC_RELEASE', COMMIT)
  vi.stubEnv('EXPO_PUBLIC_API_URL', API)
  vi.stubEnv('EXPO_PUBLIC_WEB_URL', 'https://site.test')
  vi.stubGlobal('fetch', fakeNetwork)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('o chamado aberto pela tela de erro', () => {
  it('leva o codigo, a tela e a versao', async () => {
    const { code, tapReport } = await brokenScreen()

    expect(await tapReport()).toEqual({ status: 'sent', protocol: '2026-0001' })
    expect(tickets).toEqual([
      {
        protocol: '2026-0001',
        subject: `Erro na tela, código ${code}`,
        body: [
          'Uma tela do aplicativo deu erro. Aviso enviado pelo botão "Avisar o suporte".',
          '',
          `Código do erro: ${code}`,
          'Tela: /clientes/:id',
          `Versão: ${COMMIT}`,
        ].join('\n'),
      },
    ])
  })

  it('nao leva o que estava na tela, na sessao nem na mensagem do erro', async () => {
    const { tapReport } = await brokenScreen()
    await tapReport()

    expect(toApi).toHaveLength(1)
    expect(toApi.join()).not.toMatch(ANY_PERSONAL)
    expect(toApi.join()).not.toMatch(/nao achei/)
  })

  it('sem a versao, diz que nao sabe', async () => {
    vi.stubEnv('EXPO_PUBLIC_RELEASE', '')
    const { tapReport } = await brokenScreen()
    await tapReport()

    expect(tickets[0]?.body).toMatch(/Versão: não informada$/)
  })
})

describe('tocar mais de uma vez', () => {
  it('dois toques seguidos abrem um chamado so', async () => {
    const { tapReport } = await brokenScreen()
    const [first, second] = await Promise.all([tapReport(), tapReport()])

    expect(second).toEqual(first)
    expect(await tapReport()).toEqual(first)
    expect(tickets).toHaveLength(1)
  })

  it('acha o chamado que a api abriu sem a resposta chegar', async () => {
    const { tapReport } = await brokenScreen()
    apiFailure = (init) => {
      openTicket(init)
      throw new TypeError('Network request failed')
    }
    expect(await tapReport()).toEqual({ status: 'not-sent' })

    apiFailure = undefined
    expect(await tapReport()).toEqual({ status: 'sent', protocol: '2026-0001' })
    expect(tickets).toHaveLength(1)
  })
})

describe('quando o aviso nao sai', () => {
  it('sem internet; e sai quando ela volta', async () => {
    const { tapReport } = await brokenScreen()
    isOnline = false
    expect(await tapReport()).toEqual({ status: 'not-sent' })

    isOnline = true
    expect(await tapReport()).toMatchObject({ status: 'sent' })
  })

  it('com a api fora do ar', async () => {
    const { tapReport } = await brokenScreen()
    apiFailure = () => new Response('Bad gateway', { status: 502 })

    expect(await tapReport()).toEqual({ status: 'not-sent' })
  })

  it('quando ninguem responde, sem deixar a pessoa esperando', async () => {
    const { tapReport } = await brokenScreen()
    vi.useFakeTimers()
    apiFailure = () => new Promise(() => undefined)
    const outcome = tapReport()
    await vi.advanceTimersByTimeAsync(15_000)

    expect(await outcome).toEqual({ status: 'not-sent' })
  })

  it('antes do login, e com a sessao vencida', async () => {
    const { tapReport, session } = await brokenScreen({ isSignedIn: false })
    expect(await tapReport()).toEqual({ status: 'signed-out' })

    await session.abrirSessao(
      { userId: USER_ID, nome: '', empresa: '', empresaId: null, lojas: [] },
      'vencido',
    )
    expect(await tapReport()).toEqual({ status: 'signed-out' })
  })

  it('para quem so consulta, com o motivo que a api deu', async () => {
    const { tapReport } = await brokenScreen()
    const message = 'Seu perfil tem acesso somente de leitura.'
    apiFailure = () => Response.json({ error: { code: 'FORBIDDEN', message } }, { status: 403 })

    expect(await tapReport()).toEqual({ status: 'refused', reason: message })
  })
})
