import { randomUUID } from 'node:crypto'
import type { SendWeeklyDigestDeps } from '@na-regua/core'
import { createDiscordChannel, createTeamAlerts } from '@na-regua/observability/node'
import { createFakeDiscord, type FakeDiscord } from '@na-regua/observability/test-support'
import { Queue, Worker, type Job } from 'bullmq'
import { Redis } from 'ioredis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENDA, enqueueOverdueDigest, registrarAgenda } from './agenda.js'
import { consumeWeeklyDigest } from './consumers/index.js'
import { onJobFailed } from './failed-job.js'
import { QUEUES, type QueueName } from './queues.js'
import { createWeeklyDigestLog } from './weekly-digest-log.js'

/**
 * Do agendamento ate o que chega ao canal do time — spec 014, NR-406. Redis, BullMQ
 * e Postgres de verdade; o Discord e um servidor HTTP nesta maquina.
 */

const REDIS_URL = process.env.REDIS_URL
const DATABASE_URL = process.env.DATABASE_URL

/** Segunda-feira, 21/12/2026, as 8h de Brasilia: a semana vai de 14 a 20. */
const MONDAY_8AM = new Date('2026-12-21T11:00:00.000Z')
const WEEK = '2026-12-14'
/** Quinta-feira daquela semana. */
const THURSDAY = Date.parse('2026-12-17T15:00:00.000Z')
const PERSONAL = 'Maria Souza, 529.982.247-25, 11987654321, deve R$ 1.234,56'

/* Cada teste carrega a raiz de composicao de novo, e o banco de teste acumula lojas. */
vi.setConfig({ testTimeout: 60_000 })

let discord: FakeDiscord
let prefix: string
let redis: Redis
const cleanups: (() => Promise<unknown> | unknown)[] = []

beforeEach(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  discord = await createFakeDiscord()
  prefix = `teste-resumo-${randomUUID()}`
  redis = connect(`${prefix}:`)
})
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  for (const key of await redis.keys(`${prefix}:*`)) await redis.del(key.slice(prefix.length + 1))
  redis.disconnect()
  await discord.close()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

function connect(keyPrefix?: string): Redis {
  return new Redis(REDIS_URL ?? '', {
    maxRetriesPerRequest: null,
    lazyConnect: true,
    ...(keyPrefix === undefined ? {} : { keyPrefix }),
  })
}

/** As fontes da raiz de composicao, com o canal falso no lugar do Discord. */
async function buildDigest(databaseUrl?: string): Promise<SendWeeklyDigestDeps> {
  vi.resetModules()
  vi.stubEnv('NODE_ENV', 'test')
  vi.stubEnv('REDIS_URL', REDIS_URL ?? '')
  vi.stubEnv('WEB_URL', 'https://eibuddy.example.com')
  vi.stubEnv('DATABASE_URL', databaseUrl)
  const { buildWeeklyDigestContent } = await import('./composition.js')
  return {
    ...buildWeeklyDigestContent(redis),
    digestLog: createWeeklyDigestLog(redis),
    channel: createDiscordChannel({ webhookUrl: discord.webhookUrl, retryDelaysMs: [5] }),
  }
}

const consume = (weeklyDigest: SendWeeklyDigestDeps, now = MONDAY_8AM) =>
  consumeWeeklyDigest({ weeklyDigest, now: () => now })

/** Cada worker com a sua conexao, como dois processos. */
function startWorker(run: (job: Job) => Promise<unknown>): Worker {
  const connection = connect()
  const worker = new Worker(QUEUES.weeklyDigest, run, { connection, prefix })
  cleanups.push(async () => {
    await worker.close()
    connection.disconnect()
  })
  return worker
}

function createQueue(name: QueueName = QUEUES.weeklyDigest): Queue {
  const connection = connect()
  const queue = new Queue(name, { connection, prefix })
  cleanups.push(async () => {
    await queue.obliterate({ force: true })
    await queue.close()
    connection.disconnect()
  })
  return queue
}

/** Resolve quando `count` jobs terminam de vez, com sucesso ou nao. */
function whenSettled(workers: readonly Worker[], count: number): Promise<void> {
  let settled = 0
  return new Promise((resolve) => {
    const settle = () => {
      settled += 1
      if (settled === count) resolve()
    }
    for (const worker of workers) {
      worker.on('completed', settle)
      worker.on('failed', (job) => {
        if (job?.finishedOn !== undefined) settle()
      })
    }
  })
}

describe.skipIf(!REDIS_URL)('o resumo na fila', () => {
  it('dois workers, e o pedido repetido de quem reiniciou: UMA mensagem', async () => {
    const queue = createQueue()
    const digest = await buildDigest()
    const workers = [startWorker(() => consume(digest)), startWorker(() => consume(digest))]
    const done = whenSettled(workers, 4)
    /* O agendado, e um por worker que subiu; e outro reinicio, mais tarde. */
    const opts = { attempts: 20, backoff: { type: 'fixed' as const, delay: 100 } }
    await Promise.all([1, 2, 3].map(() => queue.add(QUEUES.weeklyDigest, {}, opts)))
    await queue.add(QUEUES.weeklyDigest, {}, { ...opts, delay: 300 })
    await done

    expect(await queue.getFailedCount()).toBe(0)
    expect(discord.texts()).toHaveLength(1)
    expect(discord.texts()[0]).toContain('De 14/12/2026 a 20/12/2026')
  })

  it('Discord fora: nao fica como feito, e a tentativa seguinte entrega', async () => {
    const queue = createQueue()
    const digest = await buildDigest()
    discord.answerWith({ status: 500 }, { status: 500 }, { status: 200 })
    const worker = startWorker(() => consume(digest))
    const done = whenSettled([worker], 1)
    await queue.add(QUEUES.weeklyDigest, {}, { attempts: 3, backoff: { type: 'fixed', delay: 50 } })
    await done

    expect(discord.texts()).toHaveLength(1)
    expect(await createWeeklyDigestLog(redis).wasSent(WEEK)).toBe(true)
  })

  it('todas as tentativas falham: o proximo pedido ainda manda, e o motivo nao leva o endereco', async () => {
    const digest = await buildDigest()
    discord.answerWith({ status: 404 })
    const failure = await consume(digest).catch((error: unknown) => error)
    expect(String(failure)).toMatch(/HTTP 404/)
    expect(String(failure)).not.toContain('webhooks')

    discord.answerWith({ status: 200 })
    expect(await consume(digest)).toMatchObject({ outcome: 'sent' })
  })

  it('processo que cai entre enviar e registrar: sai de novo quando a reserva vence', async () => {
    const reservationMs = 200
    const digestLog = createWeeklyDigestLog(redis, reservationMs)
    const next = { ...(await buildDigest()), digestLog }
    const confirm = () => Promise.reject(new Error('processo morto'))
    const dying = { ...next, digestLog: { ...digestLog, confirm } }
    await expect(consume(dying)).rejects.toThrow('processo morto')

    await expect(consume(next)).rejects.toThrow(/em andamento/)
    await new Promise((resolve) => setTimeout(resolve, reservationMs + 100))
    expect(await consume(next)).toMatchObject({ outcome: 'sent' })
    expect(await consume(next)).toMatchObject({ outcome: 'already_sent' })
    expect(discord.texts()).toHaveLength(2)
  })

  it.each([
    [{}, 'so sai sozinho em producao'],
    [{ SENTRY_ENVIRONMENT: 'production' }, 'DISCORD_ALERTS_WEBHOOK_URL ausente'],
    [
      { SENTRY_ENVIRONMENT: 'production', DISCORD_ALERTS_WEBHOOK_URL: 'http://127.0.0.1/x' },
      'fora do formato',
    ],
  ])('desligado (%o): o job termina dizendo por que', async (over, reason) => {
    vi.resetModules()
    vi.stubEnv('NODE_ENV', 'test')
    vi.stubEnv('REDIS_URL', REDIS_URL!)
    vi.stubEnv('DISCORD_ALERTS_WEBHOOK_URL', '')
    vi.stubEnv('SENTRY_ENVIRONMENT', '')
    for (const [name, value] of Object.entries(over)) vi.stubEnv(name, value)
    const { montarDeps } = await import('./composition.js')

    const result = await consumeWeeklyDigest(montarDeps(new Map(), redis))
    expect(result.outcome).toBe('skipped')
    expect(result.detalhes?.motivo).toContain(reason)
  })
})

describe.skipIf(!REDIS_URL || !DATABASE_URL)('as fontes de verdade', () => {
  /** O que a api e o worker gravaram na quinta-feira. */
  async function liveThrough(): Promise<void> {
    const start = (service: 'api' | 'worker') =>
      createTeamAlerts({
        service,
        environment: 'staging',
        release: undefined,
        webhookUrl: discord.webhookUrl,
        channel: { send: async () => ({ status: 'delivered' }) },
        store: redis,
        log: () => undefined,
        now: () => THURSDAY,
      })
    const api = start('api')
    const worker = start('worker')
    api.reporter.report(new Error(PERSONAL), { route: '/clientes', method: 'GET' })
    onJobFailed(QUEUES.invoiceIssue, worker.reporter)(undefined, new Error(PERSONAL))
    await Promise.all([api.reporter.flush(1_000), worker.reporter.flush(1_000)])
    await redis.hincrby('response-times:2026-12-17T15', 'route|POST /sales|2000', 25)
  }

  it('erro, job, tempo e custo da semana chegam ao canal, sem dado pessoal', async () => {
    await liveThrough()
    expect(await consume(await buildDigest(DATABASE_URL))).toEqual({
      outcome: 'sent',
      detalhes: { week: WEEK },
    })

    const [text] = discord.texts()
    expect(text).toContain('**Resumo da semana** (teste)')
    expect(text).toContain('**1 job descartado**')
    expect(text).toContain('- NFC-e: emissão (1)')
    expect(text).toContain('**2 erros novos** na semana')
    expect(text).toContain('- `POST /sales`: até 2 s, meta 1,5 s (25 respostas)')
    expect(text).toContain('**Custo de IA**: ')
    expect(text).toContain('contados só em 1 das 168 horas da semana')
    expect(text).toContain('Métricas: <https://eibuddy.example.com/app/plataforma/metricas>')
    expect(discord.requests[0]?.body).not.toMatch(/maria|souza|529\.?982|98765|1\.?234,56/i)
  })

  it('banco fora: as lojas e o custo viram "sem dado", e o resto sai', async () => {
    await liveThrough()
    await consume(await buildDigest('postgresql://app:app@127.0.0.1:1/ninguem'))

    const [text] = discord.texts()
    expect(text).toContain('- Lojas paradas e custo de IA: a fonte não respondeu')
    expect(text).toContain('**1 job descartado**')
    expect(text).toContain('`POST /sales`')
  })

  it('sem ninguem contando na semana, e "sem dado" e nunca zero', async () => {
    const digest = await buildDigest()
    await consume(digest)
    expect(discord.texts()[0]).toContain(
      '- Jobs descartados e erros novos: nada foi medido nessa semana',
    )
  })
})

describe.skipIf(!REDIS_URL)('a hora do resumo', () => {
  it('fica agendado uma vez so, para segunda-feira as 8h de Brasilia', async () => {
    const queues = new Map<QueueName, Queue>(AGENDA.map(({ fila }) => [fila, createQueue(fila)]))
    await registrarAgenda(queues)
    await registrarAgenda(queues)

    const schedulers = await queues.get(QUEUES.weeklyDigest)!.getJobSchedulers()
    expect(schedulers).toHaveLength(1)
    const next = new Date(schedulers[0]!.next!)
    /* 1 = segunda-feira. 8h em Brasilia sao 11h em UTC. */
    expect([next.getUTCDay(), next.getUTCHours(), next.getUTCMinutes()]).toEqual([1, 11, 0])
    /* As esperas do agendado chegam ao job: uma hora de Discord fora nao perde a semana. */
    const [job] = await queues.get(QUEUES.weeklyDigest)!.getDelayed()
    expect(job?.opts).toMatchObject({
      attempts: 6,
      backoff: { type: 'exponential', delay: 300_000 },
    })
  })

  it('worker que sobe na segunda depois das 8h pede o resumo; em outro dia, nao', async () => {
    const queue = createQueue()
    expect(await enqueueOverdueDigest(queue, new Date('2026-12-21T10:59:00.000Z'))).toBe(false)
    expect(await enqueueOverdueDigest(queue, new Date('2026-12-22T11:00:00.000Z'))).toBe(false)
    expect(await queue.getWaitingCount()).toBe(0)

    const lateMonday = new Date('2026-12-21T17:30:00.000Z')
    expect(await enqueueOverdueDigest(queue, lateMonday)).toBe(true)
    const digest = await buildDigest()
    const worker = startWorker(() => consume(digest, lateMonday))
    await whenSettled([worker], 1)
    expect(discord.texts()).toHaveLength(1)
  })
})
