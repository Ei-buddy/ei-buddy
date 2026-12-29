import type { TransactionEvent } from '@sentry/core'
import {
  ENVIRONMENT,
  EVENT_ID,
  HTTP_METHOD,
  matching,
  QUEUE,
  RELEASE,
  ROUTE,
  SMALL_NUMBER,
  UUID,
} from '../allowed-event.ts'

/**
 * A LISTA DO QUE PODE SAIR num traco — FR-003, FR-005, NR-407.
 *
 * A do erro (`allowed-event.ts`) nao vale para transacao: o SDK usa outro
 * gancho, e os spans tem campos proprios. A postura e a mesma: o evento e
 * remontado do zero, e o que nao casa com um formato daqui nao sai.
 *
 * Loja e usuario NAO vao. O `requestId` leva ao log, que tem os dois.
 */

const TRACE_ID = /^[0-9a-f]{32}$/
const SPAN_ID = /^[0-9a-f]{16}$/
/** O nome da funcao em `core`, que e escrito no nosso codigo. */
export const USE_CASE = /^[a-z][A-Za-z]{2,60}$/
const PROVIDER = /^[a-z]{2,20}$/
const SPAN_STATUS =
  /^(ok|invalid_argument|unauthenticated|permission_denied|not_found|resource_exhausted|internal_error|unavailable|unknown_error)$/
const PUBLIC_KEY = /^[A-Za-z0-9]{1,64}$/

/** Cada tipo de passo, e a forma do nome que ele pode ter. */
const SPAN_NAMES = {
  handler: ROUTE,
  use_case: USE_CASE,
  'http.client': PROVIDER,
  email: PROVIDER,
} as const satisfies Readonly<Record<string, RegExp>>

export type SpanOperation = keyof typeof SPAN_NAMES

const ROOT_NAMES = { 'http.server': ROUTE, 'queue.process': QUEUE } as const
export type RootOperation = keyof typeof ROOT_NAMES

const ALLOWED_TAGS = {
  service: /^(api|worker)$/,
  route: ROUTE,
  method: HTTP_METHOD,
  queue: QUEUE,
  attempt: SMALL_NUMBER,
  requestId: UUID,
} as const satisfies Readonly<Record<string, RegExp>>
export type TraceTags = Partial<Record<keyof typeof ALLOWED_TAGS, string>>

type Spans = NonNullable<TransactionEvent['spans']>
type Span = Spans[number]

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const isHttpStatus = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599

/** Tag presente e fora do formato derruba o campo; ausente, nao aparece. */
function allowedTags(tags: TransactionEvent['tags']): Record<string, string> {
  return Object.fromEntries(
    Object.entries(ALLOWED_TAGS).flatMap(([key, format]) => {
      const text = matching(tags?.[key], format)
      return text === undefined ? [] : [[key, text]]
    }),
  )
}

function attributesOf(data: unknown): Record<string, string | number> {
  if (!isRecord(data)) return {}
  const method = matching(data['http.request.method'], HTTP_METHOD)
  const status = data['http.response.status_code']
  return {
    ...(method === undefined ? {} : { 'http.request.method': method }),
    ...(isHttpStatus(status) ? { 'http.response.status_code': status } : {}),
  }
}

/** `undefined` = nao e um passo nosso, e nao segue. */
function allowedSpan(span: Span, traceId: string): Span | undefined {
  const op = span.op as SpanOperation | undefined
  if (op === undefined || !Object.hasOwn(SPAN_NAMES, op)) return undefined
  const description = matching(span.description, SPAN_NAMES[op])
  const spanId = matching(span.span_id, SPAN_ID)
  const parentSpanId = matching(span.parent_span_id, SPAN_ID)
  if (description === undefined || spanId === undefined || parentSpanId === undefined) {
    return undefined
  }
  if (typeof span.start_timestamp !== 'number' || typeof span.timestamp !== 'number') {
    return undefined
  }
  return {
    op,
    description,
    trace_id: traceId,
    span_id: spanId,
    parent_span_id: parentSpanId,
    start_timestamp: span.start_timestamp,
    timestamp: span.timestamp,
    status: matching(span.status, SPAN_STATUS) ?? 'unknown_error',
    data: attributesOf(span.data),
  }
}

/** `null` = sem certeza do que sairia, nao sai. */
export function buildAllowedTrace(
  event: TransactionEvent,
  sampling: { readonly publicKey: string; readonly sampleRate: number },
): TransactionEvent | null {
  const trace = event.contexts?.trace
  const traceId = matching(trace?.trace_id, TRACE_ID)
  const spanId = matching(trace?.span_id, SPAN_ID)
  const op = trace?.op as RootOperation | undefined
  if (traceId === undefined || spanId === undefined || op === undefined) return null
  if (!Object.hasOwn(ROOT_NAMES, op)) return null
  if (typeof event.start_timestamp !== 'number' || typeof event.timestamp !== 'number') return null

  const tags = allowedTags(event.tags)
  const place = op === 'http.server' ? tags.route : tags.queue
  if (place === undefined) return null
  const transaction = [tags.method, place].filter(Boolean).join(' ')

  const eventId = matching(event.event_id, EVENT_ID)
  const release = matching(event.release, RELEASE)
  const environment = matching(event.environment, ENVIRONMENT)
  const publicKey = matching(sampling.publicKey, PUBLIC_KEY)
  const parentSpanId = matching(trace?.parent_span_id, SPAN_ID)
  const origin = {
    ...(release === undefined ? {} : { release }),
    ...(environment === undefined ? {} : { environment }),
  }

  return {
    type: 'transaction',
    ...(eventId === undefined ? {} : { event_id: eventId }),
    platform: 'node',
    ...origin,
    transaction,
    transaction_info: { source: op === 'http.server' ? 'route' : 'task' },
    start_timestamp: event.start_timestamp,
    timestamp: event.timestamp,
    tags,
    contexts: {
      trace: {
        trace_id: traceId,
        span_id: spanId,
        ...(parentSpanId === undefined ? {} : { parent_span_id: parentSpanId }),
        op,
        status: matching(trace?.status, SPAN_STATUS) ?? 'unknown_error',
        data: attributesOf(trace?.data),
      },
    },
    spans: (event.spans ?? []).flatMap((span) => allowedSpan(span, traceId) ?? []),
    /* Vai no cabecalho do envelope: e por ele que o Sentry sabe que um traco
       vale por dez, e nao mostra um decimo do movimento. */
    ...(publicKey === undefined
      ? {}
      : {
          sdkProcessingMetadata: {
            dynamicSamplingContext: {
              trace_id: traceId,
              public_key: publicKey,
              sample_rate: String(sampling.sampleRate),
              sampled: 'true',
              transaction,
              ...origin,
            },
          },
        }),
  }
}
