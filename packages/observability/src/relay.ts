import {
  createEventEnvelope,
  createTransport,
  getEnvelopeEndpointWithUrlEncodedAuth,
  makeDsn,
  SDK_VERSION,
  type ErrorEvent,
  type SdkMetadata,
} from '@sentry/core'
import { sentryEnvironmentOr, sentryOffReason } from './sentry-gate.ts'

/**
 * Do nosso servidor para o Sentry, com o evento ja pronto — NR-303.
 *
 * E o unico lugar por onde o site e o app chegam la. O destino vem da
 * configuracao do servidor, nunca do pedido, e o pedido que sai e montado aqui:
 * nenhum cabecalho de quem chamou (cookie, sessao, IP) e repassado.
 */

type Fetch = (url: string, init: RequestInit) => Promise<Response>

export type ErrorRelayConfig = {
  readonly dsn: string | undefined
  readonly environment: string | undefined
  /** So para teste: a rede. */
  readonly fetch?: Fetch
  /** So para teste: os operadores que a politica declara. */
  readonly declaredProcessors?: readonly string[]
}

export type ErrorRelay = {
  /** Por que nao esta enviando; ausente quando esta. */
  readonly offReason?: string
  /** Recebe evento que JA passou pela lista. Nunca rejeita. */
  readonly send: (event: ErrorEvent) => Promise<void>
}

const SENTRY_TIMEOUT_MS = 5_000

const METADATA: SdkMetadata = {
  sdk: {
    name: 'na-regua.relay',
    version: SDK_VERSION,
    /* Sem isto o Sentry anota o IP de quem entregou o evento. Seria o do nosso
       servidor, mas a politica diz que IP nenhum vai. */
    settings: { infer_ip: 'never' },
  },
}

export function createErrorRelay(config: ErrorRelayConfig): ErrorRelay {
  const environment = sentryEnvironmentOr(config.environment, 'production')
  const offReason = sentryOffReason({ dsn: config.dsn, environment }, config.declaredProcessors)
  const dsn = config.dsn === undefined ? undefined : makeDsn(config.dsn)
  if (offReason !== undefined || dsn === undefined) {
    return { offReason: offReason ?? 'SENTRY_DSN ilegivel', send: async () => undefined }
  }

  const request: Fetch = config.fetch ?? ((url, init) => fetch(url, init))
  const url = getEnvelopeEndpointWithUrlEncodedAuth(dsn, undefined, METADATA.sdk)
  /* O transporte do SDK respeita o "pare" do Sentry quando a cota acaba. */
  const transport = createTransport({ recordDroppedEvent: () => undefined }, async ({ body }) => {
    const response = await request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-sentry-envelope' },
      body: body as string,
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(SENTRY_TIMEOUT_MS),
    })
    return {
      statusCode: response.status,
      headers: {
        'x-sentry-rate-limits': response.headers.get('x-sentry-rate-limits'),
        'retry-after': response.headers.get('retry-after'),
      },
    }
  })

  return {
    send: async (event) => {
      try {
        await transport.send(createEventEnvelope({ ...event, environment }, dsn, METADATA))
      } catch {
        /* Sentry fora do ar nao pode virar erro nosso — FR-007. */
      }
    },
  }
}
