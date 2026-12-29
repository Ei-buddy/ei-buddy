import { HTTP_METHOD, matching, ROUTE } from '../allowed-event.ts'
import type { SentryTransport } from '../sentry-client.ts'
import { sentryOffReason } from '../sentry-gate.ts'
import { statusOfHttp, watchProviderCalls } from './provider-calls.ts'
import {
  recordResponseTime,
  startResponseTimeRecorder,
  type ResponseTimeStore,
} from './response-times.ts'
import {
  preciseNow,
  readTraceParent,
  runInTrace,
  startTrace,
  withSpan,
  type Trace,
} from './trace.ts'
import { createTraceSender, type TraceSender } from './trace-sender.ts'

/**
 * O que a api e o worker ligam na subida para saber o que esta lento — NR-407.
 *
 * Sao duas medidas independentes. O tempo de resposta conta TUDO, no Redis, com
 * ou sem Sentry. O traco e um sorteio, vai para o Sentry e mostra onde o tempo de
 * uma requisicao foi gasto.
 */

export type PerformanceMonitorConfig = {
  readonly service: 'api' | 'worker'
  readonly dsn: string | undefined
  readonly environment: string
  readonly release: string | undefined
  /** `SENTRY_TRACES_SAMPLE_RATE`, como veio do ambiente. */
  readonly tracesSampleRate: string | undefined
  readonly store: ResponseTimeStore
  readonly log: (message: string, fields: Record<string, string>) => void
  /** So para teste. */
  readonly transport?: SentryTransport
  readonly declaredProcessors?: readonly string[]
  readonly providerHosts?: Readonly<Record<string, string>>
  readonly flushEveryMs?: number
  readonly now?: () => number
}

export type RequestTimer = {
  /** O que rodar aqui dentro entra no traco. */
  run<T>(handler: () => T): T
  finish(statusCode: number): void
}

export type PerformanceMonitor = {
  startRequest(request: {
    /** Rota MODELO; ausente quando nenhuma rota atendeu. */
    readonly route: string | undefined
    readonly method: string
    readonly requestId: string
  }): RequestTimer
  runJob<T>(
    job: {
      readonly queue: string
      readonly attempt: number
      /** `job.opts.telemetry?.metadata`, que `queueTrace` escreveu. */
      readonly parent?: string | undefined
    },
    work: () => Promise<T>,
  ): Promise<T>
  /** Por que nenhum traco sai; ausente quando sai. O tempo de resposta nao para. */
  readonly tracesOffReason?: string
  close(timeoutMs: number): Promise<void>
}

/**
 * Um em cada dez. A cota do Sentry e de 5 milhoes de passos por mes nos planos
 * gratis e Team, e uma requisicao comum tem uns 4: cabem 12,5 milhoes de
 * requisicoes por mes, umas 400 mil por dia. A conta esta no README.
 */
const DEFAULT_SAMPLE_RATE = 0.1

const NO_ROUTE = 'unmatched'

type SampleRate = { readonly rate: number } | { readonly offReason: string }

function sampleRateFrom(text: string | undefined): SampleRate {
  if (text === undefined) return { rate: DEFAULT_SAMPLE_RATE }
  const rate = Number(text)
  if (!(rate >= 0 && rate <= 1)) {
    return { offReason: 'SENTRY_TRACES_SAMPLE_RATE nao e um numero de 0 a 1' }
  }
  return rate === 0 ? { offReason: 'SENTRY_TRACES_SAMPLE_RATE=0' } : { rate }
}

type Tracing =
  { readonly sender: TraceSender; readonly rate: number } | { readonly offReason: string }

async function startTracing(config: PerformanceMonitorConfig): Promise<Tracing> {
  /* Os mesmos portoes do envio de erros: chave da Uniao Europeia e, em producao,
     a politica que cita o Sentry — FR-035. */
  const offReason = sentryOffReason(config, config.declaredProcessors)
  if (offReason !== undefined) return { offReason }
  const sampling = sampleRateFrom(config.tracesSampleRate)
  if ('offReason' in sampling) return sampling
  try {
    return {
      sender: await createTraceSender({ ...config, sampleRate: sampling.rate }),
      rate: sampling.rate,
    }
  } catch {
    return { offReason: 'o SDK do Sentry nao carregou' }
  }
}

/** Nunca lanca: sem Sentry e sem Redis, o processo sobe do mesmo jeito (FR-007). */
export async function createPerformanceMonitor(
  config: PerformanceMonitorConfig,
): Promise<PerformanceMonitor> {
  const { service } = config
  const tracing = await startTracing(config)
  const stopWatching = watchProviderCalls(config.providerHosts)
  const recorder = startResponseTimeRecorder({
    store: config.store,
    onUnavailable: (error) =>
      config.log('tempo de resposta nao gravado: fica na memoria ate o Redis voltar', {
        motivo: error instanceof Error ? error.name : typeof error,
      }),
    ...(config.now === undefined ? {} : { now: config.now }),
    ...(config.flushEveryMs === undefined ? {} : { flushEveryMs: config.flushEveryMs }),
  })

  const isSampled = (): boolean => 'sender' in tracing && Math.random() < tracing.rate

  function finishTrace(trace: Trace, end: Omit<Parameters<TraceSender['send']>[1], 'endedAt'>) {
    if (trace.isFinished || !('sender' in tracing)) return
    trace.isFinished = true
    tracing.sender.send(trace, { ...end, endedAt: preciseNow() })
  }

  return {
    ...('offReason' in tracing ? { tracesOffReason: tracing.offReason } : {}),

    startRequest: ({ route, method, requestId }) => {
      const startedAt = performance.now()
      const model = matching(route, ROUTE)
      const trace =
        model !== undefined && isSampled()
          ? startTrace('http.server', { service, route: model, method, requestId })
          : undefined

      return {
        run: (handler) =>
          trace === undefined
            ? handler()
            : runInTrace(trace, () => withSpan('handler', model ?? NO_ROUTE, handler)),
        finish: (statusCode) => {
          const verb = matching(method, HTTP_METHOD) ?? 'OTHER'
          const name = `${verb} ${model ?? NO_ROUTE}`
          recordResponseTime('route', name, performance.now() - startedAt)
          if (trace === undefined) return
          finishTrace(trace, {
            status: statusOfHttp(statusCode),
            attributes: { 'http.response.status_code': statusCode },
          })
        },
      }
    },

    runJob: async ({ queue, attempt, parent: metadata }, work) => {
      const startedAt = performance.now()
      /* Job de uma requisicao sorteada sai junto com ela; os outros, no sorteio. */
      const parent = 'sender' in tracing ? readTraceParent(metadata) : undefined
      const trace =
        parent !== undefined || isSampled()
          ? startTrace('queue.process', { service, queue, attempt: String(attempt), parent })
          : undefined
      let status: 'ok' | 'internal_error' = 'internal_error'
      try {
        const result = await (trace === undefined ? work() : runInTrace(trace, work))
        status = 'ok'
        return result
      } finally {
        recordResponseTime('job', queue, performance.now() - startedAt)
        if (trace !== undefined) finishTrace(trace, { status, attributes: {} })
      }
    },

    close: async (timeoutMs) => {
      stopWatching()
      await Promise.all([
        recorder.close(timeoutMs),
        'sender' in tracing ? tracing.sender.flush(timeoutMs) : undefined,
      ])
    },
  }
}
