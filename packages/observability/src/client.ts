import type { ErrorEvent } from '@sentry/core'
import { buildAllowedEvent } from './allowed-event.ts'
import { parsePublishedStack } from './published-stack.ts'

/**
 * O erro de tela, do navegador e do app — spec 014, NR-303.
 *
 * Nao carrega SDK: monta o evento com a lista do que pode sair e o entrega ao
 * NOSSO servidor, que confere de novo e fala com o Sentry (`relay.ts`). Assim o
 * Sentry nao ve o IP de quem usa, a chave nao vai para o aparelho, e o PDV nao
 * paga o peso de uma biblioteca.
 *
 * Nada aqui grava em disco, em cookie ou no `localStorage`.
 */

export { isForeignError } from './published-stack.ts'
export type { ErrorEvent } from '@sentry/core'

export type ClientIds = {
  readonly companyId?: string | undefined
  readonly userId?: string | undefined
}

export type ClientErrorReporterConfig = {
  readonly service: 'web' | 'mobile'
  /** O commit que gerou o pacote. */
  readonly release?: string | undefined
  /** A rota MODELO da tela aberta agora. */
  readonly route: () => string | undefined
  readonly ids?: () => ClientIds
  /** Leva ao nosso servidor. Rejeita so quando nao houve resposta (sem rede). */
  readonly deliver: (event: ErrorEvent) => Promise<unknown>
}

export interface ClientErrorReporter {
  /**
   * Envia e devolve o codigo do erro, que e o id dele no Sentry. Nunca lanca. O
   * mesmo erro de novo devolve o mesmo codigo e nao envia outra vez.
   */
  capture(error: unknown, options?: { readonly isFatal?: boolean }): string
  /** A api respondeu com falha: se a tela quebrar em seguida, os dois se ligam. */
  noteFailedRequest(requestId: unknown): void
  /** Tenta de novo o que ficou sem rede. Quem chama sabe que a rede voltou. */
  retryPending(): Promise<void>
  /** Espera o que esta saindo, ate o teto. So para antes de o app fechar. */
  flush(timeoutMs: number): Promise<void>
}

/** O que espera a rede voltar, em memoria. Fechou, perdeu. */
const MAX_PENDING = 10
/** Tela que quebra em laco nao vira enxurrada. */
const MAX_PER_MINUTE = 10
const MINUTE_MS = 60_000
/** Depois disto, a falha da api ja nao explica a tela. */
const FAILED_REQUEST_LASTS_MS = 10_000

/** So precisa nao repetir. `crypto` nao existe no Hermes. */
function newEventId(): string {
  return Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('')
}

function textProperty(error: unknown, name: string): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  const value = (error as Record<string, unknown>)[name]
  return typeof value === 'string' ? value : undefined
}

export function createClientErrorReporter(config: ClientErrorReporterConfig): ClientErrorReporter {
  const seen = new WeakMap<object, string>()
  const inFlight = new Set<Promise<void>>()
  let pending: ErrorEvent[] = []
  let isRetrying = false
  let windowStart = 0
  let sentInWindow = 0
  let failedRequest: { readonly id: string; readonly at: number } | undefined

  function isOverLimit(now: number): boolean {
    if (now - windowStart >= MINUTE_MS) {
      windowStart = now
      sentInWindow = 0
    }
    sentInWindow += 1
    return sentInWindow > MAX_PER_MINUTE
  }

  function recentRequestId(now: number): string | undefined {
    if (failedRequest === undefined || now - failedRequest.at > FAILED_REQUEST_LASTS_MS) return
    return failedRequest.id
  }

  function toEvent(error: unknown, eventId: string, isFatal: boolean, now: number): ErrorEvent {
    const { companyId, userId } = config.ids?.() ?? {}
    return buildAllowedEvent(
      {
        type: undefined,
        event_id: eventId,
        timestamp: now / 1_000,
        platform: 'javascript',
        level: isFatal ? 'fatal' : 'error',
        ...(config.release === undefined ? {} : { release: config.release }),
        tags: {
          service: config.service,
          route: config.route(),
          requestId: textProperty(error, 'requestId') ?? recentRequestId(now),
          digest: textProperty(error, 'digest'),
          companyId,
        },
        ...(userId === undefined ? {} : { user: { id: userId } }),
      },
      error,
      parsePublishedStack,
    )
  }

  function keepForLater(event: ErrorEvent): void {
    /* Cheio, fica o mais antigo: o primeiro erro costuma explicar os outros. */
    if (pending.length < MAX_PENDING) pending.push(event)
  }

  async function send(event: ErrorEvent): Promise<void> {
    try {
      await config.deliver(event)
    } catch {
      keepForLater(event)
    }
  }

  function capture(error: unknown, { isFatal = false } = {}): string {
    const isObject = typeof error === 'object' && error !== null
    const known = isObject ? seen.get(error) : undefined
    if (known !== undefined) return known

    const eventId = newEventId()
    if (isObject) seen.set(error, eventId)
    try {
      const now = Date.now()
      if (isOverLimit(now)) return eventId
      const sending = send(toEvent(error, eventId, isFatal, now))
      inFlight.add(sending)
      void sending.finally(() => inFlight.delete(sending))
    } catch {
      /* Um erro que nao da para ler. Relatar nao pode virar o segundo erro. */
    }
    return eventId
  }

  return {
    capture,
    noteFailedRequest: (requestId) => {
      if (typeof requestId === 'string') failedRequest = { id: requestId, at: Date.now() }
    },
    retryPending: async () => {
      if (isRetrying || pending.length === 0) return
      isRetrying = true
      const waiting = pending
      pending = []
      /* Um de cada vez, para nao disputar a rede com a venda. */
      for (const event of waiting) await send(event)
      isRetrying = false
    },
    flush: async (timeoutMs) => {
      await Promise.race([
        Promise.all(inFlight),
        new Promise((resolve) => setTimeout(resolve, timeoutMs)),
      ])
    },
  }
}
