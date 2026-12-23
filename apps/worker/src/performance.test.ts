import { randomUUID } from 'node:crypto'
import {
  createPerformanceMonitor,
  queueTrace,
  readResponseTimes,
} from '@na-regua/observability/node'
import {
  ANY_PERSONAL,
  createCapturingTransport,
  FAKE_DSN,
  PERSONAL,
} from '@na-regua/observability/test-support'
import { Queue, Worker } from 'bullmq'
import { Redis } from 'ioredis'
import { describe, expect, it } from 'vitest'
import { QUEUES } from './queues.js'

/** Do job enfileirado ate o traco dele — spec 014, NR-407. Redis e BullMQ de verdade. */

const REDIS_URL = process.env.REDIS_URL
const HOUR = 60 * 60_000

describe.skipIf(!REDIS_URL)('traco do job', () => {
  it('segue o da requisicao que pediu, e o tempo da fila fica gravado', async () => {
    const sentry = createCapturingTransport()
    const prefix = `teste-traco-${randomUUID()}`
    const connection = new Redis(REDIS_URL!, { maxRetriesPerRequest: null })
    const store = new Redis(REDIS_URL!, { keyPrefix: `${prefix}:` })
    const monitor = await createPerformanceMonitor({
      service: 'worker',
      dsn: FAKE_DSN,
      environment: 'staging',
      release: undefined,
      tracesSampleRate: '1',
      store,
      log: () => undefined,
      transport: sentry.transport,
    })
    const queue = new Queue(QUEUES.invoiceIssue, { connection, prefix })
    const worker = new Worker(
      QUEUES.invoiceIssue,
      (job) =>
        monitor.runJob(
          {
            queue: QUEUES.invoiceIssue,
            attempt: job.attemptsMade + 1,
            parent: job.opts.telemetry?.metadata,
          },
          async () => undefined,
        ),
      { connection, prefix },
    )
    const done = new Promise((resolve) => worker.on('completed', resolve))

    const requestId = randomUUID()
    const request = monitor.startRequest({ route: '/vendas/:id/nota', method: 'POST', requestId })
    await request.run(() =>
      queue.add(QUEUES.invoiceIssue, { name: PERSONAL.name, cpf: PERSONAL.cpf }, queueTrace()),
    )
    request.finish(202)
    await done
    await worker.close()
    await monitor.close(1_000)

    const job = sentry.traces().find(({ transaction }) => transaction === QUEUES.invoiceIssue)
    expect(job).toMatchObject({
      tags: { service: 'worker', queue: 'invoice-issue', attempt: '1', requestId },
      contexts: { trace: { trace_id: requestId.replaceAll('-', ''), op: 'queue.process' } },
    })
    expect(sentry.envelopes.join()).not.toMatch(ANY_PERSONAL)

    const period = { from: new Date(Date.now() - HOUR), to: new Date(Date.now() + HOUR) }
    expect(await readResponseTimes(store, period)).toMatchObject({
      times: [
        { kind: 'job', name: 'invoice-issue', count: 1, status: 'no_target' },
        { kind: 'route', name: 'POST /vendas/:id/nota', count: 1 },
      ],
    })

    await queue.obliterate({ force: true })
    await queue.close()
    for (const key of await store.keys(`${prefix}:response-times:*`)) {
      await store.del(key.slice(prefix.length + 1))
    }
    store.disconnect()
    connection.disconnect()
  })
})
