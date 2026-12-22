import {
  ABOVE_ALL,
  HOUR_MS,
  hourKey,
  type ResponseTimeKind,
  type ResponseTimeStore,
} from './response-times.ts'
import { responseTimeTarget, type ResponseTimeTarget } from './response-time-targets.ts'

/** O p95 de um periodo, para o resumo de segunda-feira — FR-006, FR-012, NR-407. */

export type MeasuredTime = {
  readonly kind: ResponseTimeKind
  /** `POST /sales`, `openai`, `invoice-issue`, `answer`. */
  readonly name: string
  readonly count: number
  /** O teto da faixa em que o p95 caiu. `Infinity` = acima de 60 s. */
  readonly p95Ms: number
  /** Ausente = nenhum requisito define meta. */
  readonly target?: ResponseTimeTarget
  readonly status: 'within' | 'over' | 'no_target'
}

export type ResponseTimesReading =
  | {
      readonly status: 'ok'
      /** Em ordem de tipo e nome. */
      readonly times: readonly MeasuredTime[]
      /** Horas do periodo com alguma medida: poucas = a medida ficou parada. */
      readonly measuredHours: number
    }
  /** Fonte fora do ar, ou periodo sem medida. Nunca vira "tudo dentro da meta". */
  | { readonly status: 'no_data'; readonly reason: 'unavailable' | 'empty' }

const PERCENTILE = 0.95
/** O cliente do worker espera o Redis para sempre: o resumo nao pode esperar. */
const READ_TIMEOUT_MS = 5_000

type Histogram = Map<number, number>

function percentileOf(histogram: Histogram, count: number): number {
  let seen = 0
  for (const [limit, amount] of [...histogram].sort(([a], [b]) => a - b)) {
    seen += amount
    if (seen >= count * PERCENTILE) return limit
  }
  return Infinity
}

function measuredTime(id: string, histogram: Histogram): MeasuredTime {
  const separator = id.indexOf('|')
  const kind = id.slice(0, separator) as ResponseTimeKind
  const name = id.slice(separator + 1)
  const count = [...histogram.values()].reduce((sum, amount) => sum + amount, 0)
  const p95Ms = percentileOf(histogram, count)
  const target = responseTimeTarget(kind, name)
  if (target === undefined) return { kind, name, count, p95Ms, status: 'no_target' }
  return { kind, name, count, p95Ms, target, status: p95Ms > target.p95Ms ? 'over' : 'within' }
}

async function readHours(
  store: ResponseTimeStore,
  keys: readonly string[],
): Promise<readonly Record<string, string>[]> {
  const commands = store.pipeline()
  for (const key of keys) commands.hgetall(key)
  const replies = (await commands.exec()) ?? []
  return replies.map(([error, hour]) => {
    if (error !== null) throw error
    return hour as Record<string, string>
  })
}

async function beforeDeadline<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('o Redis nao respondeu')), timeoutMs)
  })
  try {
    return await Promise.race([work, deadline])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Le de `from` (inclusive) ate `to` (exclusive), em horas cheias. As medidas
 * ficam guardadas por 35 dias.
 *
 * Nunca lanca: quem monta o resumo mostra `no_data` como "sem dado" e segue.
 */
export async function readResponseTimes(
  store: ResponseTimeStore,
  period: { readonly from: Date; readonly to: Date },
  timeoutMs = READ_TIMEOUT_MS,
): Promise<ResponseTimesReading> {
  const keys: string[] = []
  const start = Math.floor(period.from.getTime() / HOUR_MS) * HOUR_MS
  for (let at = start; at < period.to.getTime(); at += HOUR_MS) keys.push(hourKey(at))
  if (keys.length === 0) return { status: 'no_data', reason: 'empty' }

  let hours: readonly Record<string, string>[]
  try {
    hours = await beforeDeadline(readHours(store, keys), timeoutMs)
  } catch {
    return { status: 'no_data', reason: 'unavailable' }
  }

  const histograms = new Map<string, Histogram>()
  for (const hour of hours) {
    for (const [field, amount] of Object.entries(hour)) {
      const separator = field.lastIndexOf('|')
      const id = field.slice(0, separator)
      const bucket = field.slice(separator + 1)
      const limit = bucket === ABOVE_ALL ? Infinity : Number(bucket)
      const histogram = histograms.get(id) ?? new Map<number, number>()
      histogram.set(limit, (histogram.get(limit) ?? 0) + Number(amount))
      histograms.set(id, histogram)
    }
  }
  if (histograms.size === 0) return { status: 'no_data', reason: 'empty' }

  return {
    status: 'ok',
    measuredHours: hours.filter((hour) => Object.keys(hour).length > 0).length,
    times: [...histograms]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([id, histogram]) => measuredTime(id, histogram)),
  }
}
