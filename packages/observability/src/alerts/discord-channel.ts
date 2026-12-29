/**
 * O canal do time no Discord — spec 014, NR-405. O resumo semanal (NR-406) usa
 * o mesmo `send`.
 */

export type DeliveryResult =
  | { readonly status: 'delivered' }
  /** So codigo HTTP ou de rede: a mensagem do `fetch` pode trazer a URL, que e segredo. */
  | { readonly status: 'failed'; readonly reason: string }

export interface TeamChannel {
  /** Nunca lanca. Resolve em ate 2 minutos, entregue ou nao. */
  send(text: string): Promise<DeliveryResult>
}

const MAX_CONTENT = 2_000
/** Um link nosso nao precisa virar cartao no canal. */
const SUPPRESS_EMBEDS = 1 << 2
const ATTEMPT_TIMEOUT_MS = 10_000
const RETRY_DELAYS_MS: readonly number[] = [2_000, 20_000]
/** O Discord pode pedir minutos; o alerta tem 2 no total. */
const MAX_RETRY_AFTER_MS = 30_000

const WEBHOOK_EXAMPLE = 'https://discord.com/api/webhooks/ID/TOKEN'
/** `ptb` e `canary` sao os aplicativos de teste do Discord, e copiam o endereco deles. */
const WEBHOOK_URL =
  /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+$/
const LOCAL_HOST = /^(127\.0\.0\.1|localhost)$/

/** Por que o canal esta desligado, ou `undefined` se pode ligar. */
export function discordOffReason(
  webhookUrl: string | undefined,
  environment: string,
): string | undefined {
  if (webhookUrl === undefined) return 'DISCORD_ALERTS_WEBHOOK_URL ausente'
  if (WEBHOOK_URL.test(webhookUrl)) return undefined
  /* Um destino falso na propria maquina, para ver a mensagem sem ter canal. */
  const isLocal = URL.canParse(webhookUrl) && LOCAL_HOST.test(new URL(webhookUrl).hostname)
  if (isLocal && environment !== 'production') return undefined
  return `DISCORD_ALERTS_WEBHOOK_URL fora do formato ${WEBHOOK_EXAMPLE}`
}

type Attempt =
  DeliveryResult | { readonly status: 'retry'; readonly reason: string; afterMs?: number }

function networkFailure(error: unknown): string {
  const { name, cause } = (error ?? {}) as { name?: unknown; cause?: { code?: unknown } }
  const code = cause?.code ?? name
  return typeof code === 'string' && /^[A-Za-z_]{1,40}$/.test(code) ? code : 'falha de rede'
}

async function attempt(url: string, body: string, timeoutMs: number): Promise<Attempt> {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    })
    await response.body?.cancel()
    if (response.ok) return { status: 'delivered' }

    const reason = `HTTP ${response.status}`
    if (response.status === 429) {
      const seconds = Number(response.headers.get('retry-after'))
      return { status: 'retry', reason, ...(seconds > 0 ? { afterMs: seconds * 1_000 } : {}) }
    }
    /* 401 e 404: o webhook foi apagado. Insistir faz o Discord bloquear o IP. */
    return { status: response.status >= 500 ? 'retry' : 'failed', reason }
  } catch (error) {
    return { status: 'retry', reason: networkFailure(error) }
  }
}

export type DiscordChannelConfig = {
  readonly webhookUrl: string
  /** So para teste. */
  readonly retryDelaysMs?: readonly number[]
  readonly attemptTimeoutMs?: number
}

export function createDiscordChannel({
  webhookUrl,
  retryDelaysMs = RETRY_DELAYS_MS,
  attemptTimeoutMs = ATTEMPT_TIMEOUT_MS,
}: DiscordChannelConfig): TeamChannel {
  /* `wait`: sem ele o Discord responde 204 antes de saber se publicou. */
  const url = new URL(webhookUrl)
  url.searchParams.set('wait', 'true')

  return {
    async send(text) {
      const body = JSON.stringify({
        content: text.slice(0, MAX_CONTENT),
        flags: SUPPRESS_EMBEDS,
        /* Nem `@everyone` escrito por engano notifica alguem. */
        allowed_mentions: { parse: [] },
      })
      for (const delayMs of [...retryDelaysMs, undefined]) {
        const result = await attempt(url.href, body, attemptTimeoutMs)
        if (result.status !== 'retry') return result
        if (delayMs === undefined) return { status: 'failed', reason: result.reason }
        const waitMs = Math.min(result.afterMs ?? delayMs, MAX_RETRY_AFTER_MS)
        await new Promise((resolve) => setTimeout(resolve, waitMs).unref())
      }
      return { status: 'failed', reason: 'sem tentativas' }
    },
  }
}
