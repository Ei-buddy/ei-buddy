import { MOBILE_SCREENS, type UsageEventNameFrom } from '@na-regua/contracts/usage-catalog'
import { API_URL } from './api'
import { currentScreenName, RELEASE } from './error-capture'
import { lerToken, sessionOwner } from './session'

/**
 * Os eventos de uso do app — spec 014, FR-026 a FR-031, NR-414. O par de
 * `usage-events.ts` do site.
 *
 * Vao para a NOSSA api, em lote, e so com o nome do evento, a tela e a versao. Nada vai
 * para o disco: o lote espera uns segundos em memoria, e o que nao sair na primeira
 * tentativa (sem internet, api fora) se perde.
 *
 * Nada aqui lanca nem devolve promessa, e nada passa pelo `chamarApi`: um 401 daqui
 * nao pode mandar ao login quem esta no meio de uma venda.
 */

type ScreenEvent = UsageEventNameFrom<'screen'>

/** O teto e o do contrato; o teste de tela confere. */
const MAX_BATCH = 20
const MAX_AGE_MS = 10 * 60 * 1_000
/** Seis lotes por minuto: a api aceita trinta por pessoa. */
export const USAGE_FLUSH_DELAY_MS = 10_000
/** Medir nao segura conexao. */
const TIMEOUT_MS = 3_000
/** O que o contrato aceita como versao. */
const COMMIT = /^[0-9a-f]{40}$/

type Queued = {
  readonly name: ScreenEvent
  readonly screen: string
  /** De que sessao e: trocou de conta ou de loja antes de sair, nao sai. */
  readonly owner: string
  readonly at: number
}

let queue: Queued[] = []
let timer: ReturnType<typeof setTimeout> | undefined

const isMobileScreen = (screen: string): boolean =>
  (MOBILE_SCREENS as readonly string[]).includes(screen)

const appVersion = (): string | undefined =>
  RELEASE !== undefined && COMMIT.test(RELEASE) ? RELEASE : undefined

async function deliver(path: string, payload: unknown, token?: string): Promise<void> {
  const abort = new AbortController()
  const timeout = setTimeout(() => abort.abort(), TIMEOUT_MS)
  try {
    await fetch(`${API_URL}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify(payload),
      signal: abort.signal,
    })
  } catch {
    /* Sem internet: o lote e descartado. */
  } finally {
    clearTimeout(timeout)
  }
}

async function send(batch: readonly Queued[]): Promise<void> {
  const token = await lerToken()
  if (token === null) return

  const now = Date.now()
  const owner = sessionOwner()
  const events = batch
    /* Com o app suspenso, o temporizador dispara muito depois. */
    .filter((event) => event.owner === owner && now - event.at <= MAX_AGE_MS)
    .map(({ name, screen, at }) => ({
      name,
      screen,
      platform: 'mobile',
      appVersion: appVersion(),
      /* Relogio ajustado no meio daria idade negativa. */
      ageMs: Math.max(0, now - at),
    }))
  if (events.length === 0) return

  await deliver('/usage-events', { events }, token)
}

/** Manda o que esta na fila, uma vez so. */
export function flushUsage(): void {
  const batch = queue
  discardUsage()
  if (batch.length === 0) return
  void send(batch).catch(() => undefined)
}

/** Esvazia a fila sem mandar. */
export function discardUsage(): void {
  clearTimeout(timer)
  timer = undefined
  queue = []
}

/** Registra o que a pessoa fez. Sem conta aberta, ou fora das telas do app, nada. */
export function trackUsage(
  name: ScreenEvent,
  screen: string | undefined = currentScreenName(),
): void {
  const owner = sessionOwner()
  if (owner === undefined || screen === undefined || !isMobileScreen(screen)) return

  queue.push({ name, screen, owner, at: Date.now() })
  if (queue.length >= MAX_BATCH) return flushUsage()
  timer ??= setTimeout(flushUsage, USAGE_FLUSH_DELAY_MS)
}

/** O unico evento de antes do login. Sai sozinho, sem sessao — FR-031. */
export function trackSignupStarted(): void {
  void deliver('/usage-events/anonymous', {
    name: 'signup_started',
    platform: 'mobile',
    screen: '/criar-conta',
    appVersion: appVersion(),
  })
}
