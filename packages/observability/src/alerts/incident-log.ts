import { randomUUID } from 'node:crypto'
import { beforeDeadline } from '../deadline.ts'

/**
 * O que quebrou na semana, para o resumo de segunda-feira — FR-012, NR-406.
 *
 * O alerta avisa e esquece: a memoria dele so diz se ja avisou, e o descarte sai
 * da lista de falhas quando alguem o resolve. Aqui fica QUANDO cada coisa
 * aconteceu, em tres listas ordenadas pelo instante: a impressao digital do erro
 * (um hash), o nome da fila, e as horas em que api e worker estavam contando.
 * Nenhuma loja, pessoa, valor ou texto de erro.
 */

/** O pedaco do ioredis que se usa aqui. */
export type IncidentStore = {
  zadd(key: string, nx: 'NX', score: number, member: string): Promise<unknown>
  zrangebyscore(key: string, min: number, max: string): Promise<string[]>
  zremrangebyscore(key: string, min: '-inf', max: number): Promise<unknown>
}

const HOUR_MS = 60 * 60_000
const DAY_MS = 24 * HOUR_MS

const NEW_ERRORS = 'incidents:new-errors'
const DISCARDED_JOBS = 'incidents:discarded-jobs'
/** Sem ela, uma semana sem ninguem contando seria igual a uma semana sem erro. */
const WATCHED_HOURS = 'incidents:watched-hours'

/** O mesmo prazo da memoria do alerta de erro novo — FR-036. */
const ERROR_KEPT_MS = 90 * DAY_MS
/** O mesmo das medidas de tempo: cobre a semana do resumo, com folga. */
const KEPT_MS = 35 * DAY_MS

const WATCH_EVERY_MS = 10 * 60_000
const WRITE_TIMEOUT_MS = 1_000
const READ_TIMEOUT_MS = 5_000

type Service = 'api' | 'worker'

export type IncidentLog = {
  /** So a primeira vez conta: o mesmo erro mantem a data em que apareceu. */
  recordError(fingerprint: string): Promise<void>
  recordDiscardedJob(queue: string): Promise<void>
}

/** Nunca lanca: contar nao pode atrapalhar o alerta, nem a resposta (FR-007). */
export function startIncidentLog(config: {
  readonly service: Service
  readonly store: IncidentStore
  readonly now: () => number
}): IncidentLog {
  const { service, store, now } = config

  async function add(key: string, member: string, at: number, keptMs: number): Promise<void> {
    try {
      const commands = Promise.all([
        store.zremrangebyscore(key, '-inf', now() - keptMs),
        store.zadd(key, 'NX', at, member),
      ])
      await beforeDeadline(commands, WRITE_TIMEOUT_MS)
    } catch {
      /* A hora sem registro aparece no resumo como contagem parcial. */
    }
  }

  function watch(): void {
    const hour = Math.floor(now() / HOUR_MS) * HOUR_MS
    void add(WATCHED_HOURS, `${service}|${hour}`, hour, KEPT_MS)
  }
  watch()
  setInterval(watch, WATCH_EVERY_MS).unref()

  return {
    recordError: (fingerprint) => add(NEW_ERRORS, fingerprint, now(), ERROR_KEPT_MS),
    recordDiscardedJob: (queue) => add(DISCARDED_JOBS, `${queue}|${randomUUID()}`, now(), KEPT_MS),
  }
}

export type IncidentsReading =
  | {
      readonly status: 'ok'
      readonly newErrors: number
      /** Uma entrada por fila com descarte, da que tem mais para a que tem menos. */
      readonly discardedJobs: readonly { readonly queue: string; readonly count: number }[]
      /** Horas do periodo em que api E worker estavam contando. */
      readonly watchedHours: number
    }
  /** Redis fora, ou ninguem contando no periodo. Nunca vira zero. */
  | { readonly status: 'no_data'; readonly reason: 'unavailable' | 'empty' }

function countByQueue(members: readonly string[]): { queue: string; count: number }[] {
  const counts = new Map<string, number>()
  for (const member of members) {
    const queue = member.slice(0, member.lastIndexOf('|'))
    counts.set(queue, (counts.get(queue) ?? 0) + 1)
  }
  return [...counts]
    .map(([queue, count]) => ({ queue, count }))
    .sort((a, b) => b.count - a.count || a.queue.localeCompare(b.queue))
}

function hoursWatchedByBoth(members: readonly string[]): number {
  const watched = new Set(members)
  return members.filter(
    (member) => member.startsWith('api|') && watched.has(member.replace('api|', 'worker|')),
  ).length
}

/** Le de `from` (inclusive) ate `to` (exclusive). Nunca lanca, como `readResponseTimes`. */
export async function readIncidents(
  store: IncidentStore,
  period: { readonly from: Date; readonly to: Date },
  timeoutMs = READ_TIMEOUT_MS,
): Promise<IncidentsReading> {
  const read = (key: string): Promise<string[]> =>
    store.zrangebyscore(key, period.from.getTime(), `(${period.to.getTime()}`)

  try {
    const [errors, jobs, hours] = await beforeDeadline(
      Promise.all([read(NEW_ERRORS), read(DISCARDED_JOBS), read(WATCHED_HOURS)]),
      timeoutMs,
    )
    if (hours.length === 0) return { status: 'no_data', reason: 'empty' }
    return {
      status: 'ok',
      newErrors: errors.length,
      discardedJobs: countByQueue(jobs),
      watchedHours: hoursWatchedByBoth(hours),
    }
  } catch {
    return { status: 'no_data', reason: 'unavailable' }
  }
}
