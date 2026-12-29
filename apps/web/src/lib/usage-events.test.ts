import {
  anonymousUsageEventInputSchema,
  MAX_USAGE_EVENT_AGE_MS,
  MAX_USAGE_EVENTS_PER_BATCH,
  usageEventBatchInputSchema,
  usageEventInputSchema,
  type UsageEventInput,
} from '@na-regua/contracts'
import { ANY_PERSONAL, PERSONAL } from '@na-regua/observability/test-support'
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * O evento de uso, da tela ate a api — NR-413.
 *
 * So a rede e o navegador sao falsos: o lote passa pela rota de verdade do site, e
 * a api de mentira recusa o que o contrato recusaria.
 */

const COMMIT = '0d7df3840d7df3840d7df3840d7df3840d7df384'
const CUSTOMER_ID = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b01'
const SITE = 'https://exemplo.test'

type ApiCall = { readonly path: string; readonly init: RequestInit }

let toApi: ApiCall[]
let beacons: number
let isApiUp: boolean
let settled: Promise<unknown>[]
let page: EventTarget
let browser: { onLine: boolean; sendBeacon?: (path: string, body: string) => boolean }

/** O que o navegador faz com um lote: entrega a rota do site, com o cookie. */
async function toSite(path: string, body: string): Promise<Response> {
  const headers = { cookie: 'nr_session=sessao-secreta' }
  const request = new NextRequest(`${SITE}${path}`, { method: 'POST', headers, body })
  const route =
    path === '/api/uso'
      ? await import('../app/api/uso/route')
      : await import('../app/api/uso/anonimo/route')
  return route.POST(request)
}

async function fakeFetch(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
  const url = String(input)
  if (url === '/api/erros') return Response.json({ enabled: true, release: COMMIT })
  if (!url.startsWith('http://api.local')) return toSite(url, String(init.body))
  if (!isApiUp) throw new TypeError('fetch failed')
  toApi.push({ path: url.replace('http://api.local', ''), init })
  return Response.json({ accepted: 1, rejected: [] }, { status: 202 })
}

/** Os eventos que a api receberia, conferidos um a um pelo contrato. */
async function received(): Promise<UsageEventInput[]> {
  await vi.waitFor(async () => Promise.all(settled))
  return toApi
    .filter(({ path }) => path === '/usage-events')
    .flatMap(({ init }) => usageEventBatchInputSchema.parse(JSON.parse(String(init.body))).events)
    .map((event) => usageEventInputSchema.parse(event))
}

const open = (path: string) => vi.stubGlobal('location', new URL(path, SITE))

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  toApi = []
  settled = []
  beacons = 0
  isApiUp = true
  page = new EventTarget()
  browser = {
    onLine: true,
    sendBeacon: (path, body) => {
      beacons += 1
      settled.push(toSite(path, body))
      return true
    },
  }
  vi.stubEnv('API_URL', 'http://api.local')
  vi.stubGlobal('fetch', fakeFetch)
  vi.stubGlobal('window', page)
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }))
  vi.stubGlobal('navigator', browser)
  open('/app/vendas/nova')
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('o lote', () => {
  it('junta uns segundos de uso num pedido so, na ordem e com a sessao', async () => {
    const { trackUsage } = await import('./usage-events')
    trackUsage('sale_started')
    vi.advanceTimersByTime(4_000)
    trackUsage('sale_item_added')
    expect(beacons).toBe(0)
    vi.advanceTimersByTime(6_000)

    expect(await received()).toMatchObject([
      { name: 'sale_started', screen: '/app/vendas/nova', platform: 'web', ageMs: 10_000 },
      { name: 'sale_item_added', ageMs: 6_000 },
    ])
    expect(toApi).toHaveLength(1)
    expect(new Headers(toApi[0]!.init.headers).get('authorization')).toBe('Bearer sessao-secreta')
  })

  it('leva a versao no ar depois que ela e conhecida', async () => {
    const { flushUsage, trackUsage } = await import('./usage-events')
    trackUsage('screen_viewed')
    await vi.waitFor(async () => {
      trackUsage('buddy_opened')
      flushUsage()
      expect((await received()).at(-1)?.appVersion).toBe(COMMIT)
    })
  })

  it('os tetos sao os do contrato: cheio sai na hora, sem passar de vinte', async () => {
    const { MAX_AGE_MS, MAX_BATCH, trackUsage } = await import('./usage-events')
    expect([MAX_BATCH, MAX_AGE_MS]).toEqual([MAX_USAGE_EVENTS_PER_BATCH, MAX_USAGE_EVENT_AGE_MS])

    for (let i = 0; i < MAX_BATCH; i += 1) trackUsage('sale_item_added')
    expect(await received()).toHaveLength(MAX_BATCH)
  })

  it('do endereco so sai a rota modelo; de tela desconhecida nao sai nada', async () => {
    const { flushUsage, trackUsage } = await import('./usage-events')
    open(`/app/clientes/${CUSTOMER_ID}?busca=${PERSONAL.cpf}`)
    trackUsage('charge_started')
    open(`/${encodeURIComponent(PERSONAL.name)}`)
    trackUsage('error_screen_viewed')
    flushUsage()

    expect((await received()).map(({ screen }) => screen)).toEqual(['/app/clientes/:id'])
    expect(JSON.stringify(toApi)).not.toMatch(ANY_PERSONAL)
    expect(JSON.stringify(toApi)).not.toContain(CUSTOMER_ID)
  })
})

describe('a aba que some', () => {
  it.each([
    ['fechada', () => page.dispatchEvent(new Event('pagehide'))],
    [
      'escondida',
      () => {
        Object.assign(document, { visibilityState: 'hidden' })
        document.dispatchEvent(new Event('visibilitychange'))
      },
    ],
  ])('%s: entrega o que estava na fila, sem esperar o relogio', async (_how, vanish) => {
    const { startUsageDelivery, trackUsage } = await import('./usage-events')
    startUsageDelivery()
    trackUsage('sale_abandoned')
    vanish()
    expect((await received()).map(({ name }) => name)).toEqual(['sale_abandoned'])
  })

  it('navegador sem `sendBeacon` usa o pedido que sobrevive a aba', async () => {
    delete browser.sendBeacon
    const requests: RequestInit[] = []
    vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
      if (url === '/api/uso') requests.push(init)
      return fakeFetch(url, init)
    })
    const { flushUsage, trackUsage } = await import('./usage-events')
    trackUsage('sale_abandoned')
    flushUsage()

    await vi.waitFor(async () => expect(await received()).toHaveLength(1))
    expect(requests).toMatchObject([{ keepalive: true }])
  })
})

describe('quando nao da para enviar', () => {
  it('api fora do ar: o lote se perde, nada estoura e nada se repete', async () => {
    const unhandled: unknown[] = []
    const note = (error: unknown) => void unhandled.push(error)
    process.on('unhandledRejection', note)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    isApiUp = false
    delete browser.sendBeacon
    vi.stubGlobal('fetch', async () => Promise.reject(new TypeError('Failed to fetch')))

    const { trackUsage } = await import('./usage-events')
    trackUsage('sale_started')
    vi.advanceTimersByTime(60 * 60 * 1_000)
    await new Promise((resolve) => setImmediate(resolve))

    expect(unhandled).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
    process.off('unhandledRejection', note)
  })

  it('sem internet a fila espera, e o que ficou velho demais nao sai', async () => {
    const { startUsageDelivery, trackUsage } = await import('./usage-events')
    startUsageDelivery()
    browser.onLine = false
    trackUsage('sale_started')
    vi.advanceTimersByTime(MAX_USAGE_EVENT_AGE_MS)
    trackUsage('sale_item_added')
    vi.advanceTimersByTime(20_000)
    expect(beacons).toBe(0)

    browser.onLine = true
    page.dispatchEvent(new Event('online'))
    expect((await received()).map(({ name }) => name)).toEqual(['sale_item_added'])
  })

  it('sem internet por muito tempo a fila tem teto', async () => {
    const { flushUsage, trackUsage } = await import('./usage-events')
    browser.onLine = false
    for (let i = 0; i < 500; i += 1) trackUsage('sale_item_added')
    browser.onLine = true
    flushUsage()
    expect(await received()).toHaveLength(100)
  })
})

describe('antes do login', () => {
  it('o cadastro iniciado sai na hora, sem a sessao que o navegador tiver', async () => {
    const { trackSignupStarted } = await import('./usage-events')
    trackSignupStarted()
    await vi.waitFor(() => expect(toApi).toHaveLength(1))

    const [{ path, init }] = toApi as [ApiCall]
    expect(path).toBe('/usage-events/anonymous')
    expect(anonymousUsageEventInputSchema.parse(JSON.parse(String(init.body)))).toMatchObject({
      name: 'signup_started',
      screen: '/criar-conta',
    })
    expect(JSON.stringify(init)).not.toContain('sessao-secreta')
  })
})
