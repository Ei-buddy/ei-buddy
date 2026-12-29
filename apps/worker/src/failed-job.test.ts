import { randomUUID } from 'node:crypto'
import { createErrorReporter } from '@na-regua/observability/node'
import {
  createBrokenTransport,
  createCapturingTransport,
  FAKE_DSN,
} from '@na-regua/observability/test-support'
import { Queue, Worker } from 'bullmq'
import { Redis } from 'ioredis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { onJobFailed } from './failed-job.js'
import { QUEUES } from './queues.js'
import { FalhaPermanente } from './retry.js'

/**
 * Do job que falha ate os bytes que chegariam ao Sentry — spec 014, NR-401.
 *
 * Contra um Redis de verdade: quantas vezes o BullMQ tenta, e o que ele diz da
 * tentativa, sao comportamento dele e nao nosso.
 */

const REDIS_URL = process.env.REDIS_URL
const ATTEMPTS = 3

type LogLine = { msg: string; attempt: number; descartado: boolean; level: string }

const cleanups: (() => Promise<unknown>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  vi.restoreAllMocks()
})

async function runFailingJob(
  error: Error,
  payload: Record<string, unknown>,
  transport = createCapturingTransport().transport,
) {
  const lines: LogLine[] = []
  const keep = (line: string) => void lines.push(JSON.parse(line) as LogLine)
  vi.spyOn(console, 'log').mockImplementation(keep)
  vi.spyOn(console, 'error').mockImplementation(keep)

  const { reporter } = await createErrorReporter({
    service: 'worker',
    dsn: FAKE_DSN,
    environment: 'staging',
    release: '0d7df384',
    transport,
  })

  const connection = new Redis(REDIS_URL!, { maxRetriesPerRequest: null })
  /* Prefixo proprio: nunca encosta na fila de quem esta desenvolvendo. */
  const prefix = `teste-falha-${randomUUID()}`
  const queue = new Queue(QUEUES.invoiceIssue, { connection, prefix })
  const worker = new Worker(
    QUEUES.invoiceIssue,
    async () => {
      throw error
    },
    { connection, prefix },
  )
  cleanups.push(
    () => connection.quit(),
    () => queue.close(),
    () => queue.obliterate({ force: true }),
    () => worker.close(),
  )

  const handle = onJobFailed(QUEUES.invoiceIssue, reporter)
  const finished = new Promise<void>((resolve) => {
    worker.on('failed', (job, erro) => {
      handle(job, erro)
      if (job?.finishedOn !== undefined) resolve()
    })
  })
  await queue.add(QUEUES.invoiceIssue, payload, {
    attempts: ATTEMPTS,
    backoff: { type: 'fixed', delay: 10 },
  })
  await finished
  await reporter.flush(200)
  return lines
}

describe.skipIf(!REDIS_URL)('job que esgota as tentativas', () => {
  it('chega UMA vez, com fila, tentativa, referencia e loja', async () => {
    const sentry = createCapturingTransport()
    const saleId = randomUUID()
    const companyId = randomUUID()
    const lines = await runFailingJob(
      Object.assign(new Error('Focus NFe respondeu 502'), { provedor: 'focusnfe', status: 502 }),
      { saleId, companyId },
      sentry.transport,
    )

    expect(sentry.events()).toHaveLength(1)
    expect(sentry.events()[0]).toMatchObject({
      release: '0d7df384',
      transaction: 'invoice-issue',
      tags: {
        service: 'worker',
        queue: 'invoice-issue',
        attempt: String(ATTEMPTS),
        maxAttempts: String(ATTEMPTS),
        jobRef: saleId,
        companyId,
      },
    })
    expect(sentry.events()[0]?.exception.values[0]?.value).toBe('provider=focusnfe status=502')

    /* O log conta igual: so a ultima e descarte. */
    expect(lines.map(({ attempt, level, descartado }) => ({ attempt, level, descartado }))).toEqual(
      [
        { attempt: 1, level: 'warn', descartado: false },
        { attempt: 2, level: 'warn', descartado: false },
        { attempt: 3, level: 'error', descartado: true },
      ],
    )
  })

  it('nao leva o conteudo do job nem o que o erro cita', async () => {
    const sentry = createCapturingTransport()
    await runFailingJob(
      new Error('Maria Souza, 529.982.247-25, 11987654321, maria@exemplo.com.br deve 1.234,56'),
      {
        id: '11987654321',
        companyId: 'Maria Souza',
        to: '11987654321',
        body: 'Oi Maria, faltam R$ 1.234,56',
        document: '52998224725',
      },
      sentry.transport,
    )

    expect(sentry.envelopes).toHaveLength(1)
    expect(sentry.envelopes.join('')).not.toMatch(/maria|529\.?982|98765|exemplo|1\.?234,56/i)
  })

  it('falha permanente tambem chega uma vez so', async () => {
    const sentry = createCapturingTransport()
    await runFailingJob(new FalhaPermanente('payload invalido'), {}, sentry.transport)

    expect(sentry.events()).toHaveLength(1)
    expect(sentry.events()[0]?.exception.values[0]?.type).toBe('FalhaPermanente')
  })

  it('com o Sentry fora do ar, o job termina e o log continua', async () => {
    const lines = await runFailingJob(new Error('x'), {}, createBrokenTransport('hangs'))

    expect(lines).toHaveLength(ATTEMPTS)
    expect(lines.at(-1)).toMatchObject({ msg: 'job falhou', descartado: true })
  })
})
