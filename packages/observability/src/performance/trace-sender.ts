import type { TransactionEvent } from '@sentry/core'
import { createSentryClient, type SentryClientConfig } from '../sentry-client.ts'
import { buildAllowedTrace } from './allowed-trace.ts'
import type { Attributes, SpanStatus, Trace } from './trace.ts'

export type TraceSender = {
  /** Nunca lanca e nunca espera a rede. */
  send(trace: Trace, end: TraceEnd): void
  flush(timeoutMs: number): Promise<void>
}

export type TraceEnd = {
  readonly endedAt: number
  readonly status: SpanStatus
  readonly attributes: Attributes
}

const inSeconds = (ms: number): number => ms / 1_000

function toEvent(trace: Trace, end: TraceEnd): TransactionEvent {
  return {
    type: 'transaction',
    start_timestamp: inSeconds(trace.startedAt),
    timestamp: inSeconds(end.endedAt),
    tags: trace.tags,
    contexts: {
      trace: {
        trace_id: trace.traceId,
        span_id: trace.spanId,
        ...(trace.parentSpanId === undefined ? {} : { parent_span_id: trace.parentSpanId }),
        op: trace.op,
        status: end.status,
        data: { ...end.attributes },
      },
    },
    spans: trace.spans.map((span) => ({
      op: span.op,
      description: span.name,
      trace_id: trace.traceId,
      span_id: span.spanId,
      parent_span_id: span.parentSpanId,
      start_timestamp: inSeconds(span.startedAt),
      timestamp: inSeconds(span.endedAt),
      status: span.status,
      data: { ...span.attributes },
    })),
  }
}

export async function createTraceSender(
  config: SentryClientConfig & { readonly sampleRate: number },
): Promise<TraceSender> {
  const publicKey = config.dsn === undefined ? '' : new URL(config.dsn).username
  const { client, newScope } = await createSentryClient(config, () => ({
    beforeSendTransaction: (event) => {
      try {
        return buildAllowedTrace(event, { publicKey, sampleRate: config.sampleRate })
      } catch {
        /* Sem certeza do que sairia, nao sai. */
        return null
      }
    },
  }))

  return {
    send: (trace, end) => {
      try {
        client.captureEvent(toEvent(trace, end), {}, newScope())
      } catch {
        /* Perder um traco nao pode custar uma resposta — FR-007. */
      }
    },
    flush: async (timeoutMs) => {
      try {
        await client.flush(timeoutMs)
      } catch {
        /* Encerrar nao pode depender do Sentry. */
      }
    },
  }
}
