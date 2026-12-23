import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ErrorContext } from '../error-reporter.ts'
import { createIncidentMemory } from '../test-support/index.ts'
import { readIncidents, type IncidentStore } from './incident-log.ts'
import { createTeamAlerts, type TeamAlerts } from './team-alerts.ts'

/**
 * Do erro relatado ate a contagem da semana — FR-012, NR-406. O Redis de verdade
 * esta em `weekly-digest.test.ts`, no worker.
 */

const HOUR_MS = 60 * 60_000
const DAY_MS = 24 * HOUR_MS
/** A segunda-feira, 0h em Brasilia. */
const MONDAY = Date.parse('2026-12-14T03:00:00.000Z')
const WEEK = { from: new Date(MONDAY), to: new Date(MONDAY + 7 * DAY_MS) }

const SALE: ErrorContext = { route: '/sales', method: 'POST' }
const READ: ErrorContext = { route: '/clientes', method: 'GET' }
const DISCARDED: ErrorContext = { queue: 'invoice-issue', attempt: 5, maxAttempts: 5 }

let clock: number
let store: IncidentStore
const running: TeamAlerts[] = []

beforeEach(() => {
  clock = MONDAY
  store = createIncidentMemory()
})
afterEach(async () => {
  await Promise.all(running.splice(0).map(({ reporter }) => reporter.flush(1_000)))
})

function start(service: 'api' | 'worker', environment = 'production'): TeamAlerts {
  const alerts = createTeamAlerts({
    service,
    environment,
    release: undefined,
    webhookUrl: 'https://discord.com/api/webhooks/1/token',
    channel: { send: async () => ({ status: 'delivered' }) },
    store: { ...store, set: async () => 'OK' as const, del: async () => 1 },
    log: () => undefined,
    now: () => clock,
  })
  running.push(alerts)
  return alerts
}

/** O mesmo defeito, sempre do mesmo ponto do codigo. */
const boom = () => new TypeError('Maria Souza, 529.982.247-25')
const otherBoom = () => new RangeError('x')

async function report(alerts: TeamAlerts, error: Error, context: ErrorContext): Promise<void> {
  alerts.reporter.report(error, context)
  await alerts.reporter.flush(1_000)
}

describe('o que quebrou na semana', () => {
  it('conta cada erro uma vez, na semana em que apareceu', async () => {
    const api = start('api')
    start('worker')
    clock = MONDAY - 1
    await report(api, otherBoom(), READ)
    clock = MONDAY + DAY_MS
    await report(api, boom(), READ)
    clock = MONDAY + 2 * DAY_MS
    await report(api, boom(), READ)
    await report(api, otherBoom(), READ)
    /* Falha em venda avisa na hora, e tambem e novidade da semana. */
    await report(api, boom(), SALE)

    expect(await readIncidents(store, WEEK)).toMatchObject({ status: 'ok', newErrors: 2 })
  })

  it('fora de producao, onde erro novo nao avisa, a conta existe do mesmo jeito', async () => {
    await report(start('api', 'dev'), boom(), READ)
    expect(await readIncidents(store, WEEK)).toMatchObject({ newErrors: 1 })
  })

  it('conta cada job descartado, por fila, e o domingo 23:59 ainda e desta semana', async () => {
    const worker = start('worker')
    await report(worker, boom(), DISCARDED)
    clock = WEEK.to.getTime() - 1
    await report(worker, boom(), DISCARDED)
    await report(worker, boom(), { queue: 'low-stock-digest' })
    clock = WEEK.to.getTime()
    await report(worker, boom(), DISCARDED)

    expect(await readIncidents(store, WEEK)).toMatchObject({
      discardedJobs: [
        { queue: 'invoice-issue', count: 2 },
        { queue: 'low-stock-digest', count: 1 },
      ],
    })
  })

  it('semana contada e sem erro e zero; semana em que ninguem contou e sem dado', async () => {
    expect(await readIncidents(store, WEEK)).toEqual({ status: 'no_data', reason: 'empty' })
    start('api')
    start('worker')
    expect(await readIncidents(store, WEEK)).toEqual({
      status: 'ok',
      newErrors: 0,
      discardedJobs: [],
      watchedHours: 1,
    })
  })

  it('a hora so vale com api e worker contando', async () => {
    start('worker')
    expect(await readIncidents(store, WEEK)).toMatchObject({ status: 'ok', watchedHours: 0 })
  })

  it('Redis fora ou pendurado e sem dado, e nao lanca', async () => {
    const storeThat = (answer: () => Promise<never>): IncidentStore => ({
      zadd: answer,
      zrangebyscore: answer,
      zremrangebyscore: answer,
    })
    const unavailable = { status: 'no_data', reason: 'unavailable' }
    const refuses = storeThat(() => Promise.reject(new Error('ECONNREFUSED')))
    const hangs = storeThat(() => new Promise<never>(() => undefined))
    expect(await readIncidents(refuses, WEEK)).toEqual(unavailable)
    expect(await readIncidents(hangs, WEEK, 20)).toEqual(unavailable)
  })
})
