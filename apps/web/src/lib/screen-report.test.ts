import { openTicketInputSchema } from '@na-regua/contracts'
import { ANY_PERSONAL, PERSONAL, SENTENCE } from '@na-regua/observability/test-support'
import { NextRequest } from 'next/server'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * O aviso ao suporte, da tela de erro ate a api — NR-404.
 *
 * So a rede e falsa. O pedido passa pela rota de verdade do site, e a api de
 * mentira recusa o que o contrato recusaria. O que ela recebe e varrido inteiro.
 */

const session = vi.hoisted(() => ({ token: 'sessao-secreta' as string | undefined }))
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: () => (session.token === undefined ? undefined : { value: session.token }),
  }),
}))

const COMMIT = '0d7df3840d7df3840d7df3840d7df3840d7df384'
const CUSTOMER_ID = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b01'
const SITE = 'https://exemplo.test'

type Ticket = { readonly protocol: string; readonly subject: string; readonly body: string }

let isOnline: boolean
let tickets: Ticket[]
/** Tudo o que chegou a api, cru: endereco, cabecalhos e corpo. */
let toApi: string[]
/** Resposta no lugar da normal, para as falhas. */
let apiFailure: (() => Response | Promise<Response>) | undefined

const ticketOutput = ({ protocol, subject }: Ticket) => ({ protocol, subject, status: 'open' })

async function fakeApi(url: string, init: RequestInit): Promise<Response> {
  toApi.push(JSON.stringify([url, init]))
  if (apiFailure !== undefined) return apiFailure()
  if (init.method !== 'POST') return Response.json({ tickets: tickets.map(ticketOutput) })
  return Response.json(openTicket(init), { status: 201 })
}

function openTicket(init: RequestInit) {
  const { subject, body } = openTicketInputSchema.parse(JSON.parse(String(init.body)))
  const ticket = { protocol: `2026-000${tickets.length + 1}`, subject, body }
  tickets.push(ticket)
  return ticketOutput(ticket)
}

async function fakeNetwork(input: string | URL | Request, init: RequestInit = {}) {
  const url = String(input)
  if (url.startsWith('http://api.local')) return fakeApi(url, init)
  if (!isOnline) throw new TypeError('Failed to fetch')
  if (url === '/api/erros') return (await import('../app/api/erros/route')).GET()

  const route = await import('../app/api/suporte/chamados/route')
  if (init.method !== 'POST') return route.GET()
  return route.POST(new NextRequest(`${SITE}${url}`, { method: 'POST', body: init.body }))
}

/** Uma tela que quebrou, com dado de gente no endereco e no erro. */
async function brokenScreen(path = `/app/clientes/${CUSTOMER_ID}?busca=${PERSONAL.cpf}`) {
  vi.stubGlobal('location', new URL(path, SITE))
  const { captureScreenError } = await import('./error-capture')
  const { reportScreen } = await import('./screen-report')
  const code = captureScreenError(new Error(`nao achei ${SENTENCE}`))
  return { code, tapReport: () => reportScreen(code) }
}

beforeAll(async () => {
  await import('../app/api/suporte/chamados/route')
}, 30_000)

beforeEach(() => {
  vi.resetModules()
  session.token = 'sessao-secreta'
  isOnline = true
  tickets = []
  toApi = []
  apiFailure = undefined
  vi.stubEnv('API_URL', 'http://api.local')
  vi.stubEnv('SENTRY_DSN', '')
  vi.stubEnv('DEPLOY_TAG', COMMIT)
  vi.stubGlobal('fetch', fakeNetwork)
  vi.stubGlobal('document', {
    title: `Cliente ${PERSONAL.name}`,
    body: { innerText: SENTENCE },
    activeElement: { value: PERSONAL.cpf },
  })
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
          'Uma tela do site deu erro. Aviso enviado pelo botão "Avisar o suporte".',
          '',
          `Código do erro: ${code}`,
          'Tela: /app/clientes/:id',
          `Versão: ${COMMIT}`,
        ].join('\n'),
      },
    ])
  })

  it('nao leva o que estava na tela, no endereco nem na mensagem do erro', async () => {
    const { tapReport } = await brokenScreen()
    await tapReport()

    expect(toApi).toHaveLength(1)
    expect(toApi.join()).not.toMatch(ANY_PERSONAL)
    expect(toApi.join()).not.toContain(CUSTOMER_ID)
    expect(toApi.join()).not.toMatch(/busca|nao achei/)
  })

  it('diz que nao sabe a tela e a versao, sem escrever o endereco', async () => {
    vi.stubEnv('DEPLOY_TAG', '')
    const { tapReport } = await brokenScreen(`/endereco-de-${PERSONAL.name}`)
    await tapReport()

    expect(tickets[0]?.body).toMatch(/Tela: não identificada\nVersão: não informada$/)
    expect(toApi.join()).not.toMatch(ANY_PERSONAL)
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

  it('acha o chamado que a api abriu sem conseguir responder', async () => {
    const { tapReport } = await brokenScreen()
    const answerLost = vi.fn(async () => {
      tickets.push({ ...openTicketFrom(toApi.at(-1)), protocol: '2026-0077' })
      return new Response(null, { status: 503 })
    })
    apiFailure = answerLost
    expect(await tapReport()).toEqual({ status: 'not-sent' })

    apiFailure = undefined
    expect(await tapReport()).toEqual({ status: 'sent', protocol: '2026-0077' })
    expect(tickets).toHaveLength(1)
  })
})

const openTicketFrom = (request: string | undefined): Omit<Ticket, 'protocol'> => {
  const [, init] = JSON.parse(request ?? '[]') as [string, { body: string }]
  return openTicketInputSchema.parse(JSON.parse(init.body))
}

describe('quando o aviso nao sai', () => {
  it('sem internet; e sai quando ela volta', async () => {
    const { tapReport } = await brokenScreen()
    isOnline = false
    expect(await tapReport()).toEqual({ status: 'not-sent' })

    isOnline = true
    expect(await tapReport()).toMatchObject({ status: 'sent' })
    expect(tickets).toHaveLength(1)
  })

  it('com a api fora do ar', async () => {
    const { tapReport } = await brokenScreen()
    apiFailure = () => Promise.reject(new TypeError('ECONNREFUSED'))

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

  it('sem entrar na conta, e com a sessao vencida', async () => {
    const { tapReport } = await brokenScreen('/login')
    session.token = undefined
    expect(await tapReport()).toEqual({ status: 'signed-out' })

    session.token = 'vencida'
    apiFailure = () => Response.json({ error: { code: 'UNAUTHORIZED' } }, { status: 401 })
    expect(await tapReport()).toEqual({ status: 'signed-out' })
  })

  it('para quem so consulta, com o motivo que a api deu', async () => {
    const { tapReport } = await brokenScreen()
    const message = 'Seu perfil tem acesso somente de leitura.'
    apiFailure = () => Response.json({ error: { code: 'FORBIDDEN', message } }, { status: 403 })

    expect(await tapReport()).toEqual({ status: 'refused', reason: message })
  })
})
