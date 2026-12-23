import type { UsageEventNameFrom } from '@na-regua/contracts/usage-catalog'
import { currentRelease } from './error-capture'
import { routeModelOf } from './route-model'

/**
 * Os eventos de uso das telas — spec 014, FR-026 a FR-031, NR-413.
 *
 * Vao para o NOSSO servidor, em lote, e so com o nome do evento, a rota MODELO e a
 * versao. A fila mora na memoria da aba: nada fica no aparelho.
 *
 * Nada aqui lanca nem devolve promessa. Perder um evento e aceitavel; atrapalhar
 * quem esta vendendo, nao. Por isso o lote que falha nao e mandado de novo.
 */

type ScreenEvent = UsageEventNameFrom<'screen'>

const USAGE_PATH = '/api/uso'
const ANONYMOUS_PATH = '/api/uso/anonimo'

/** Os dois tetos sao os do contrato; `usage-events.test.ts` confere. */
export const MAX_BATCH = 20
export const MAX_AGE_MS = 10 * 60 * 1_000
/** Sem internet, a fila para de crescer aqui e perde os mais antigos. */
const MAX_QUEUED = 100
/** Seis lotes por minuto: a api aceita trinta por pessoa. */
const FLUSH_DELAY_MS = 10_000

type Queued = {
  readonly name: ScreenEvent
  readonly screen: string
  readonly appVersion: string | undefined
  readonly at: number
}

let queue: Queued[] = []
let timer: ReturnType<typeof setTimeout> | undefined
let appVersion: string | undefined

/** O que o contrato aceita como versao: em desenvolvimento ela pode ser outra coisa. */
const COMMIT = /^[0-9a-f]{40}$/

function readAppVersion(): void {
  if (appVersion !== undefined) return
  void currentRelease().then((release) => {
    if (release !== undefined && COMMIT.test(release)) appVersion = release
  })
}

/**
 * `sendBeacon` entrega mesmo com a aba fechando, nao segura a navegacao e nao tem
 * resposta para tratar. O `fetch` cobre o navegador sem ele, ou com a fila cheia.
 */
function deliver(path: string, payload: unknown): void {
  const body = JSON.stringify(payload)
  try {
    if (navigator.sendBeacon(path, body)) return
  } catch {
    /* Sem `sendBeacon`: segue para o `fetch`. */
  }
  fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
    credentials: 'same-origin',
    keepalive: true,
  }).catch(() => undefined)
}

/** Manda o que esta na fila. Sem internet, espera ela voltar. */
export function flushUsage(): void {
  clearTimeout(timer)
  timer = undefined
  if (!navigator.onLine) return

  const now = Date.now()
  const events = queue
    .filter(({ at }) => now - at <= MAX_AGE_MS)
    /* Relogio ajustado no meio daria idade negativa. */
    .map(({ at, ...event }) => ({ ...event, platform: 'web', ageMs: Math.max(0, now - at) }))
  queue = []

  for (let start = 0; start < events.length; start += MAX_BATCH) {
    deliver(USAGE_PATH, { events: events.slice(start, start + MAX_BATCH) })
  }
}

/** Registra o que a pessoa fez nesta tela. `pathname` e o endereco, e nunca sai daqui. */
export function trackUsage(name: ScreenEvent, pathname: string = location.pathname): void {
  const screen = routeModelOf(pathname)
  if (screen === undefined) return

  readAppVersion()
  queue = [...queue, { name, screen, appVersion, at: Date.now() }].slice(-MAX_QUEUED)
  if (queue.length >= MAX_BATCH) return flushUsage()
  timer ??= setTimeout(flushUsage, FLUSH_DELAY_MS)
}

/** O unico evento de antes do login. Sai sozinho, sem sessao — FR-031. */
export function trackSignupStarted(): void {
  deliver(ANONYMOUS_PATH, { name: 'signup_started', platform: 'web', screen: '/criar-conta' })
}

/** Liga a entrega de quando a aba some. Uma vez, em `instrumentation-client`. */
export function startUsageDelivery(): void {
  window.addEventListener('pagehide', flushUsage)
  window.addEventListener('online', flushUsage)
  /* No celular a aba escondida pode nunca mais voltar, sem `pagehide`. */
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushUsage()
  })
}
