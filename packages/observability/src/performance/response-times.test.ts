import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { createMemoryStore } from '../test-support/index.ts'
import { readResponseTimes } from './read-response-times.ts'
import {
  BUDDY_TARGETS,
  READ,
  REPORT,
  responseTimeTarget,
  SALE,
  WRITE,
} from './response-time-targets.ts'
import {
  BUCKETS_MS,
  recordResponseTime,
  startResponseTimeRecorder,
  type ResponseTimeRecorder,
  type ResponseTimeStore,
} from './response-times.ts'

/** O p95 da semana, de ponta a ponta: medir, gravar e ler — FR-006, FR-012. */

/* Segunda a domingo em Brasilia: de segunda 03h UTC a outra segunda 03h UTC. */
const WEEK = { from: new Date('2026-12-14T03:00:00Z'), to: new Date('2026-12-21T03:00:00Z') }
const HOUR = 60 * 60_000

let recorders: ResponseTimeRecorder[] = []
let now = WEEK.from.getTime()

afterEach(async () => {
  await Promise.all(recorders.map((recorder) => recorder.close(50)))
  recorders = []
  now = WEEK.from.getTime()
})

function startRecorder(store: ResponseTimeStore, onUnavailable = (_error: unknown) => {}) {
  const recorder = startResponseTimeRecorder({ store, onUnavailable, now: () => now })
  recorders.push(recorder)
  return recorder
}

const repeat = (times: number, action: () => void) => Array.from({ length: times }, action)

describe('p95 da semana', () => {
  it('sai de todas as medidas, e diz se passou da meta', async () => {
    const store = createMemoryStore()
    const recorder = startRecorder(store)
    repeat(95, () => recordResponseTime('route', 'GET /sales/:id', 120))
    repeat(5, () => recordResponseTime('route', 'GET /sales/:id', 9_000))
    repeat(94, () => recordResponseTime('route', 'POST /customers', 120))
    repeat(6, () => recordResponseTime('route', 'POST /customers', 900))
    recordResponseTime('provider', 'openai', 70_000)
    await recorder.close(1_000)

    expect(await readResponseTimes(store, WEEK)).toEqual({
      status: 'ok',
      measuredHours: 1,
      times: [
        { kind: 'provider', name: 'openai', count: 1, p95Ms: Infinity, status: 'no_target' },
        {
          kind: 'route',
          name: 'GET /sales/:id',
          count: 100,
          p95Ms: 150,
          target: READ,
          status: 'within',
        },
        {
          kind: 'route',
          name: 'POST /customers',
          count: 100,
          p95Ms: 1_000,
          target: WRITE,
          status: 'over',
        },
      ],
    })
  })

  it('na meta em ponto esta dentro, e um milesimo depois esta fora', async () => {
    const store = createMemoryStore()
    const recorder = startRecorder(store)
    recordResponseTime('route', 'POST /sales', SALE.p95Ms)
    recordResponseTime('route', 'POST /expenses', WRITE.p95Ms + 0.001)
    await recorder.close(1_000)

    const reading = await readResponseTimes(store, WEEK)
    expect(
      reading.status === 'ok' && reading.times.map(({ name, status }) => [name, status]),
    ).toEqual([
      ['POST /expenses', 'over'],
      ['POST /sales', 'within'],
    ])
  })

  it('soma mais de um processo, e o que veio antes de um reinicio', async () => {
    const store = createMemoryStore()
    const first = startRecorder(store)
    recordResponseTime('job', 'invoice-issue', 100)
    await first.close(1_000)
    const second = startRecorder(store)
    recordResponseTime('job', 'invoice-issue', 100)
    await second.close(1_000)

    const reading = await readResponseTimes(store, WEEK)
    expect(reading).toMatchObject({ times: [{ name: 'invoice-issue', count: 2 }] })
  })

  it('pega a semana inteira, e nada da anterior nem da seguinte', async () => {
    const store = createMemoryStore()
    const recorder = startRecorder(store)
    for (const at of [
      WEEK.from.getTime() - 1,
      WEEK.from.getTime(),
      WEEK.to.getTime() - 1,
      WEEK.to.getTime(),
    ]) {
      now = at
      recordResponseTime('route', 'GET /sales', 10)
    }
    await recorder.close(1_000)

    expect(await readResponseTimes(store, WEEK)).toMatchObject({
      measuredHours: 2,
      times: [{ count: 2 }],
    })
  })
})

describe('sem dado', () => {
  it('semana sem medida nao vira "tudo dentro da meta"', async () => {
    expect(await readResponseTimes(createMemoryStore(), WEEK)).toEqual({
      status: 'no_data',
      reason: 'empty',
    })
  })

  it.each(['refuses', 'hangs'] as const)('Redis que %s: diz isso, sem lancar', async (failure) => {
    const store = createMemoryStore()
    store.failure = failure
    expect(await readResponseTimes(store, WEEK, 50)).toEqual({
      status: 'no_data',
      reason: 'unavailable',
    })
  })
})

describe('Redis fora do ar', () => {
  it('guarda o que mediu, avisa uma vez e grava quando ele volta', async () => {
    const store = createMemoryStore()
    const warnings: unknown[] = []
    const recorder = startResponseTimeRecorder({
      store,
      onUnavailable: (error) => warnings.push(error),
      now: () => now,
      flushEveryMs: 5,
    })
    recorders.push(recorder)

    store.failure = 'refuses'
    recordResponseTime('route', 'GET /sales', 10)
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(store.hashes.size).toBe(0)
    expect(warnings).toHaveLength(1)

    store.failure = undefined
    recordResponseTime('route', 'GET /sales', 10)
    await recorder.close(1_000)
    expect(await readResponseTimes(store, WEEK)).toMatchObject({ times: [{ count: 2 }] })
  })

  it('encerrar nao espera por ele alem do prazo', async () => {
    const store = createMemoryStore()
    store.failure = 'hangs'
    const recorder = startRecorder(store)
    recordResponseTime('route', 'GET /sales', 10)
    await expect(recorder.close(20)).resolves.toBeUndefined()
  })

  it('fora por dias, perde as horas mais antigas e nao a memoria do processo', async () => {
    const store = createMemoryStore()
    const recorder = startRecorder(store)
    for (let hour = 0; hour < 100; hour += 1) {
      now = WEEK.from.getTime() + hour * HOUR
      recordResponseTime('route', 'GET /sales', 10)
    }
    await recorder.close(1_000)
    expect(await readResponseTimes(store, WEEK)).toMatchObject({ measuredHours: 48 })
  })
})

describe('metas', () => {
  it.each([
    ['route', 'GET /customers/:id', READ],
    ['route', 'DELETE /customers/:id', WRITE],
    ['route', 'POST /sales', SALE],
    ['route', 'GET /relatorios/dre', REPORT],
    ['buddy', 'answer', BUDDY_TARGETS.answer],
    ['buddy', 'proposal', BUDDY_TARGETS.proposal],
    ['route', 'POST /agent/messages', undefined],
    ['route', 'GET unmatched', undefined],
    ['provider', 'asaas', undefined],
    ['job', 'invoice-issue', undefined],
  ] as const)('%s %s', (kind, name, target) => {
    expect(responseTimeTarget(kind, name)).toEqual(target)
  })

  /* O documento e a fonte. Quem mudar o numero la descobre aqui. */
  it.each([
    [READ, 'p95 ≤ 400 ms'],
    [WRITE, 'p95 ≤ 800 ms'],
    [SALE, '≤ 1,5 s'],
    [REPORT, '≤ 3 s'],
    [BUDDY_TARGETS.answer, 'consulta em ≤ 5 s'],
    [BUDDY_TARGETS.proposal, 'confirmação em ≤ 8 s'],
  ])('$requirement ainda diz o mesmo no documento', ({ requirement, p95Ms }, text) => {
    const file = new URL('../../../../docs/produto/requisitos-nao-funcionais.md', import.meta.url)
    const line = readFileSync(file, 'utf8')
      .split('\n')
      .find((row) => row.startsWith(`| ${requirement} |`))
    expect(line).toContain(text)
    expect(BUCKETS_MS).toContain(p95Ms)
  })
})
