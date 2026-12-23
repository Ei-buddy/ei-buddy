import { createTransport, type NodeOptions } from '@sentry/node'

export { ANY_PERSONAL, PERSONAL, SENTENCE } from './personal-data.ts'

/**
 * O Sentry de mentira: guarda os BYTES que iriam pela rede.
 *
 * O texto e o envelope ja serializado pelo SDK, com cabecalho e tudo. Varrer so
 * o evento deixaria passar o que o SDK acrescenta depois do `beforeSend`.
 */

/** Chave inventada, com a forma de uma da regiao da Uniao Europeia. */
export const FAKE_DSN = 'https://0123456789abcdef0123456789abcdef@o1.ingest.de.sentry.io/1'

export type SentEvent = {
  readonly event_id: string
  readonly level: string
  readonly release?: string
  readonly environment?: string
  readonly transaction?: string
  readonly tags: Record<string, string>
  readonly user?: { readonly id?: string }
  readonly exception: {
    readonly values: readonly {
      readonly type: string
      readonly value: string
      readonly stacktrace?: {
        readonly frames: readonly { filename: string; function: string; lineno?: number }[]
      }
    }[]
  }
}

export type SentSpan = {
  readonly op: string
  readonly description: string
  readonly span_id: string
  readonly parent_span_id: string
  readonly start_timestamp: number
  readonly timestamp: number
  readonly status: string
  readonly data: Record<string, string | number>
}

export type SentTrace = {
  readonly type: 'transaction'
  readonly transaction: string
  readonly start_timestamp: number
  readonly timestamp: number
  readonly tags: Record<string, string>
  readonly contexts: {
    readonly trace: {
      readonly trace_id: string
      readonly span_id: string
      readonly parent_span_id?: string
      readonly op: string
      readonly status: string
      readonly data: Record<string, string | number>
    }
  }
  readonly spans: readonly SentSpan[]
}

export type CapturingTransport = {
  readonly transport: NonNullable<NodeOptions['transport']>
  /** Tudo o que sairia, cru. */
  readonly envelopes: readonly string[]
  events(): readonly SentEvent[]
  traces(): readonly SentTrace[]
}

export function createCapturingTransport(): CapturingTransport {
  const envelopes: string[] = []
  return {
    envelopes,
    transport: (options) =>
      createTransport(options, async ({ body }) => {
        envelopes.push(typeof body === 'string' ? body : new TextDecoder().decode(body))
        return { statusCode: 200 }
      }),
    events: () => envelopes.flatMap(eventsInEnvelope),
    traces: () => envelopes.flatMap(eventsInEnvelope) as unknown as SentTrace[],
  }
}

/** Envelope: cabecalho, depois pares de cabecalho do item e conteudo. */
export function eventsInEnvelope(envelope: string): SentEvent[] {
  const [, ...items] = envelope.split('\n').map((line) => JSON.parse(line) as unknown)
  return items.filter((_, index) => index % 2 === 1) as SentEvent[]
}

/** O Sentry fora do ar: recusa a conexao, ou aceita e nunca responde. */
export function createBrokenTransport(
  failure: 'refuses' | 'hangs',
): NonNullable<NodeOptions['transport']> {
  return (options) =>
    createTransport(options, () =>
      failure === 'refuses'
        ? Promise.reject(new Error('ECONNREFUSED'))
        : new Promise<never>(() => undefined),
    )
}

export { createFakeProvider } from './fake-provider.ts'
export type { FakeProvider } from './fake-provider.ts'
export { createIncidentMemory, createMemoryStore } from './memory-store.ts'
export type { MemoryStore } from './memory-store.ts'
export { createFakeDiscord, FAKE_WEBHOOK_TOKEN } from './fake-discord.ts'
export type { FakeAnswer, FakeDiscord } from './fake-discord.ts'
