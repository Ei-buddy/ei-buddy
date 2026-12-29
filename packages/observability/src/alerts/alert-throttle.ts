/**
 * O mesmo alerta, uma vez por periodo — FR-010.
 *
 * Quem lembra e o Redis: vale entre api e worker e depois de reiniciar. Se ele
 * nao responde, vale a memoria do processo. O pior caso e um aviso a mais, e
 * nunca um a menos.
 */

/** O pedaco do ioredis que se usa aqui. */
export type AlertStore = {
  set(key: string, value: string, px: 'PX', ms: number, nx: 'NX'): Promise<'OK' | null>
  set(key: string, value: string, px: 'PX', ms: number): Promise<'OK'>
  del(key: string): Promise<number>
}

const KEY_PREFIX = 'team-alert:'
/** O Redis fora do ar pode pendurar o comando, em vez de recusar. */
const STORE_TIMEOUT_MS = 1_000
const MAX_REMEMBERED = 500

/**
 * A reserva enquanto o envio nao terminou. Curta: se o processo morrer no meio,
 * a proxima ocorrencia avisa. Precisa cobrir todas as tentativas do envio.
 */
const RESERVATION_MS = 150_000
/** Depois de nao conseguir enviar, para nao insistir a cada ocorrencia. */
const RETRY_AFTER_FAILURE_MS = 60_000

export type AlertThrottle = {
  /** `true` = e a sua vez de avisar. Depois, `confirm` ou `release`. */
  reserve(key: string): Promise<boolean>
  confirm(key: string, periodMs: number): Promise<void>
  release(key: string): Promise<void>
}

async function answered<T>(command: () => Promise<T>): Promise<T | 'unavailable'> {
  let timer: NodeJS.Timeout | undefined
  const deadline = new Promise<'unavailable'>((resolve) => {
    timer = setTimeout(() => resolve('unavailable'), STORE_TIMEOUT_MS)
  })
  try {
    return await Promise.race([command(), deadline])
  } catch {
    return 'unavailable'
  } finally {
    clearTimeout(timer)
  }
}

export function createAlertThrottle(
  store: AlertStore | undefined,
  now: () => number = Date.now,
): AlertThrottle {
  const quietUntil = new Map<string, number>()

  function remember(key: string, periodMs: number): void {
    quietUntil.delete(key)
    quietUntil.set(key, now() + periodMs)
    if (quietUntil.size <= MAX_REMEMBERED) return
    const [oldest] = quietUntil.keys()
    if (oldest !== undefined) quietUntil.delete(oldest)
  }

  return {
    async reserve(key) {
      if ((quietUntil.get(key) ?? 0) > now()) return false
      /* Antes do `await`: cem erros no mesmo instante passam por aqui juntos. */
      remember(key, RESERVATION_MS)
      if (store === undefined) return true
      const reply = await answered(() =>
        store.set(KEY_PREFIX + key, '1', 'PX', RESERVATION_MS, 'NX'),
      )
      return reply !== null
    },
    async confirm(key, periodMs) {
      remember(key, periodMs)
      if (store !== undefined)
        await answered(() => store.set(KEY_PREFIX + key, '1', 'PX', periodMs))
    },
    async release(key) {
      remember(key, RETRY_AFTER_FAILURE_MS)
      if (store !== undefined) await answered(() => store.del(KEY_PREFIX + key))
    },
  }
}
