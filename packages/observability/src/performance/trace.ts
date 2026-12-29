import { AsyncLocalStorage } from 'node:async_hooks'
import { randomBytes, randomUUID } from 'node:crypto'
import type { RootOperation, SpanOperation, TraceTags } from './allowed-trace.ts'
import { recordResponseTime } from './response-times.ts'

/**
 * O traco em andamento, passado de quem recebe o pedido a quem chama o provedor
 * sem ninguem no meio saber dele: `core` e os adapters nao conhecem este pacote.
 *
 * Fora de um traco sorteado, tudo aqui so chama a funcao que recebeu.
 */

export type SpanStatus =
  | 'ok'
  | 'invalid_argument'
  | 'unauthenticated'
  | 'permission_denied'
  | 'not_found'
  | 'resource_exhausted'
  | 'internal_error'
  | 'unavailable'
  | 'unknown_error'

export type Attributes = {
  readonly 'http.request.method'?: string
  readonly 'http.response.status_code'?: number
}

export type FinishedSpan = {
  readonly op: SpanOperation
  readonly name: string
  readonly spanId: string
  readonly parentSpanId: string
  readonly startedAt: number
  readonly endedAt: number
  readonly status: SpanStatus
  readonly attributes: Attributes
}

/** O que atravessa a fila: junta o job a requisicao que o pediu. */
export type TraceParent = { readonly traceId: string; readonly spanId: string }

export type Trace = {
  readonly op: RootOperation
  readonly tags: TraceTags
  readonly traceId: string
  readonly spanId: string
  readonly parentSpanId?: string
  readonly startedAt: number
  readonly spans: FinishedSpan[]
  openedSpans: number
  isFinished: boolean
}

type Position = { readonly trace: Trace; readonly spanId: string }

export type OpenSpan = {
  readonly position: Position
  end(status: SpanStatus, attributes?: Attributes): void
}

/** Uma varredura com mil lojas nao pode virar mil passos, que e o que a cota conta. */
const MAX_SPANS = 50

const current = new AsyncLocalStorage<Position>()

const newSpanId = (): string => randomBytes(8).toString('hex')
/** Em milissegundos desde 1970, sem voltar atras quando o relogio e acertado. */
export const preciseNow = (): number => performance.timeOrigin + performance.now()

/**
 * O `requestId` sem os hifens E o id do traco: quem tem o codigo do log ou do
 * erro acha o traco, e o contrario tambem.
 */
export const traceIdOf = (requestId: string): string => requestId.replaceAll('-', '').toLowerCase()

const requestIdOf = (traceId: string): string =>
  traceId.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')

export function startTrace(
  op: RootOperation,
  { requestId, parent, ...tags }: TraceTags & { readonly parent?: TraceParent | undefined },
): Trace {
  const id = parent === undefined ? (requestId ?? randomUUID()) : requestIdOf(parent.traceId)
  return {
    op,
    tags: { ...tags, requestId: id },
    traceId: traceIdOf(id),
    spanId: newSpanId(),
    ...(parent === undefined ? {} : { parentSpanId: parent.spanId }),
    startedAt: preciseNow(),
    spans: [],
    openedSpans: 0,
    isFinished: false,
  }
}

export function runInTrace<T>(trace: Trace, work: () => T): T {
  return current.run({ trace, spanId: trace.spanId }, work)
}

/** `undefined` = fora de um traco, ou ele ja tem passos demais. */
export function openSpan(op: SpanOperation, name: string): OpenSpan | undefined {
  const parent = current.getStore()
  if (parent === undefined || parent.trace.isFinished) return undefined
  const { trace } = parent
  if (trace.openedSpans >= MAX_SPANS) return undefined
  trace.openedSpans += 1

  const spanId = newSpanId()
  const startedAt = preciseNow()
  return {
    position: { trace, spanId },
    end: (status, attributes = {}) => {
      /* Trabalho que ninguem esperou: o traco ja foi embora sem ele. */
      if (trace.isFinished) return
      trace.spans.push({
        op,
        name,
        spanId,
        parentSpanId: parent.spanId,
        startedAt,
        endedAt: preciseNow(),
        status,
        attributes,
      })
    },
  }
}

/**
 * Roda `work` como um passo do traco. So acompanha `Promise` de verdade: a
 * resposta do Fastify tambem tem `then`, e esperar por ela mudaria o que a rota
 * devolve.
 */
export function withSpan<T>(op: SpanOperation, name: string, work: () => T): T {
  const span = openSpan(op, name)
  if (span === undefined) return work()
  try {
    const result = current.run(span.position, work)
    if (!(result instanceof Promise)) {
      span.end('ok')
      return result
    }
    return result.then(
      (value: unknown) => {
        span.end('ok')
        return value
      },
      (error: unknown) => {
        span.end('unknown_error')
        throw error
      },
    ) as T
  } catch (error) {
    span.end('unknown_error')
    throw error
  }
}

/** O caso de uso de `core`, com o nome da propria funcao: `traced(registerSale)(deps, ctx, input)`. */
export function traced<A extends readonly unknown[], R>(
  useCase: (...args: A) => R,
): (...args: A) => R {
  return (...args) => withSpan('use_case', useCase.name, () => useCase(...args))
}

/** O mesmo, para um objeto de casos de uso. O nome e o da chave. */
export function tracedAll<T extends object>(useCases: T): T {
  return Object.fromEntries(
    Object.entries(useCases).map(([name, useCase]) => [
      name,
      typeof useCase === 'function'
        ? (...args: unknown[]) =>
            withSpan('use_case', name, () => (useCase as (...a: unknown[]) => unknown)(...args))
        : useCase,
    ]),
  ) as T
}

/**
 * O envio por SMTP, o unico provedor que nao fala HTTP. Os outros sao medidos
 * sozinhos, em `provider-calls.ts`.
 */
export async function withEmailDelivery<T>(deliver: () => Promise<T>): Promise<T> {
  const startedAt = performance.now()
  try {
    return await withSpan('email', 'smtp', deliver)
  } finally {
    recordResponseTime('provider', 'smtp', performance.now() - startedAt)
  }
}

const TRACE_PARENT = /^([0-9a-f]{32})-([0-9a-f]{16})$/

/**
 * As opcoes que ligam o job a quem o enfileirou. Vai no campo que o BullMQ
 * reserva para isso, e nao no conteudo do job, que cada consumidor valida.
 */
export function queueTrace(): { readonly telemetry?: { readonly metadata: string } } {
  const position = current.getStore()
  if (position === undefined || position.trace.isFinished) return {}
  return { telemetry: { metadata: `${position.trace.traceId}-${position.spanId}` } }
}

export function readTraceParent(metadata: string | undefined): TraceParent | undefined {
  const [, traceId, spanId] = TRACE_PARENT.exec(metadata ?? '') ?? []
  return traceId === undefined || spanId === undefined ? undefined : { traceId, spanId }
}
