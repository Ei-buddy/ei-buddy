import diagnosticsChannel from 'node:diagnostics_channel'
import { recordResponseTime } from './response-times.ts'
import { openSpan, type OpenSpan, type SpanStatus } from './trace.ts'

/**
 * Quanto cada provedor demorou, sem mexer em nenhum adapter — FR-005, NR-407.
 *
 * O `fetch` do Node avisa, por `diagnostics_channel`, quando um pedido nasce e
 * quando a resposta acaba de chegar. Do pedido so se le o SERVIDOR, para virar um
 * nome da lista abaixo, e o metodo. O caminho e a busca tem CPF, CEP e id: nao
 * sao lidos, e por isso nao ha o que limpar.
 *
 * Provedor novo ja nasce medido, como `other`, ate entrar na lista.
 */

const PROVIDERS: readonly (readonly [host: string, provider: string])[] = [
  ['openai.com', 'openai'],
  ['graph.facebook.com', 'meta'],
  ['focusnfe.com.br', 'focusnfe'],
  /* De onde a Focus entrega o XML e o PDF da nota. */
  ['focusnfe.s3.sa-east-1.amazonaws.com', 'focusnfe'],
  ['asaas.com', 'asaas'],
  ['brasilapi.com.br', 'brasilapi'],
  ['nominatim.openstreetmap.org', 'nominatim'],
  ['discord.com', 'discord'],
  ['posthog.com', 'posthog'],
]
const UNKNOWN_PROVIDER = 'other'

export function providerOf(origin: unknown, testHosts: Readonly<Record<string, string>>): string {
  const { host, hostname } = new URL(String(origin))
  const known = PROVIDERS.find(([name]) => hostname === name || hostname.endsWith(`.${name}`))
  return testHosts[host] ?? known?.[1] ?? UNKNOWN_PROVIDER
}

const HTTP_ERRORS: Readonly<Record<number, SpanStatus>> = {
  401: 'unauthenticated',
  403: 'permission_denied',
  404: 'not_found',
  429: 'resource_exhausted',
}

export function statusOfHttp(code: number): SpanStatus {
  if (code < 400) return 'ok'
  if (code >= 500) return 'internal_error'
  return HTTP_ERRORS[code] ?? 'invalid_argument'
}

type UndiciRequest = { readonly origin?: unknown; readonly method?: string }
type UndiciMessage = {
  readonly request: UndiciRequest
  readonly response?: { readonly statusCode: number }
}

type Call = {
  readonly provider: string
  readonly startedAt: number
  readonly span: OpenSpan | undefined
  statusCode?: number
}

/** Devolve como parar de observar. */
export function watchProviderCalls(testHosts: Readonly<Record<string, string>> = {}): () => void {
  const calls = new WeakMap<UndiciRequest, Call>()

  function finish(request: UndiciRequest, failure?: SpanStatus): void {
    const call = calls.get(request)
    if (call === undefined) return
    calls.delete(request)
    const { statusCode } = call
    recordResponseTime('provider', call.provider, performance.now() - call.startedAt)
    call.span?.end(failure ?? statusOfHttp(statusCode ?? 0), {
      ...(request.method === undefined ? {} : { 'http.request.method': request.method }),
      ...(statusCode === undefined ? {} : { 'http.response.status_code': statusCode }),
    })
  }

  const listeners: Readonly<Record<string, (message: UndiciMessage) => void>> = {
    'undici:request:create': ({ request }) => {
      const provider = providerOf(request.origin, testHosts)
      const span = openSpan('http.client', provider)
      calls.set(request, { provider, startedAt: performance.now(), span })
    },
    'undici:request:headers': ({ request, response }) => {
      const call = calls.get(request)
      if (call !== undefined && response !== undefined) call.statusCode = response.statusCode
    },
    /* Chega com o corpo inteiro lido. No modelo, e quase todo o tempo. */
    'undici:request:trailers': ({ request }) => finish(request),
    'undici:request:error': ({ request }) => finish(request, 'unavailable'),
  }

  const subscriptions = Object.entries(listeners).map(([channel, listener]) => {
    const safely = (message: unknown): void => {
      try {
        listener(message as UndiciMessage)
      } catch {
        /* Erro num ouvinte derruba o processo, e medir nao vale isso — FR-007. */
      }
    }
    diagnosticsChannel.subscribe(channel, safely)
    return () => diagnosticsChannel.unsubscribe(channel, safely)
  })
  return () => subscriptions.forEach((unsubscribe) => unsubscribe())
}
