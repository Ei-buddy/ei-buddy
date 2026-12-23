import { randomUUID } from 'node:crypto'
import { createTeamAlerts } from '@na-regua/observability/node'
import { createFakeDiscord, type FakeDiscord } from '@na-regua/observability/test-support'
import { Queue, Worker } from 'bullmq'
import { Redis } from 'ioredis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { onJobFailed } from './failed-job.js'
import { QUEUES, type QueueName } from './queues.js'

/** Do job que falha ate o canal do time — spec 014, NR-405. Redis e BullMQ de verdade. */

const REDIS_URL = process.env.REDIS_URL
const ATTEMPTS = 3

let discord: FakeDiscord
let connection: Redis
let prefix: string

beforeEach(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  discord = await createFakeDiscord()
  prefix = `teste-alerta-${randomUUID()}`
  /* As opcoes de `index.ts`: com o Redis fora, este cliente espera para sempre. */
  connection = new Redis(REDIS_URL ?? '', { maxRetriesPerRequest: null, lazyConnect: true })
})
afterEach(async () => {
  connection.disconnect()
  await discord.close()
  vi.restoreAllMocks()
})

async function failJob(name: QueueName, data: Record<string, unknown>): Promise<void> {
  const alertStore = new Redis(REDIS_URL!, { maxRetriesPerRequest: null, keyPrefix: `${prefix}:` })
  const alerts = createTeamAlerts({
    service: 'worker',
    environment: 'staging',
    release: undefined,
    webhookUrl: discord.webhookUrl,
    webUrl: 'https://eibuddy.example.com',
    store: alertStore,
    log: () => undefined,
  })
  const queue = new Queue(name, { connection, prefix })
  const worker = new Worker(
    name,
    async () => {
      throw new Error('Maria Souza, 529.982.247-25, deve R$ 1.234,56')
    },
    { connection, prefix },
  )
  const handle = onJobFailed(name, alerts.reporter)
  const finished = new Promise<void>((resolve) => {
    worker.on('failed', (job, error) => {
      handle(job, error)
      if (job?.finishedOn !== undefined) resolve()
    })
  })
  await queue.add(name, data, { attempts: ATTEMPTS, backoff: { type: 'fixed', delay: 10 } })
  await finished
  await alerts.reporter.flush(5_000)
  await worker.close()
  await queue.obliterate({ force: true })
  await queue.close()
  alertStore.disconnect()
}

describe.skipIf(!REDIS_URL)('job que esgota as tentativas', () => {
  it('nota: um aviso, e o worker que reinicia nao repete', async () => {
    const saleId = randomUUID()
    const companyId = randomUUID()
    await failJob(QUEUES.invoiceIssue, { saleId, companyId, name: 'Maria Souza' })
    await failJob(QUEUES.invoiceIssue, { saleId: randomUUID(), companyId: randomUUID() })

    expect(discord.texts()).toHaveLength(1)
    const [text] = discord.texts()
    expect(text).toContain('**Falha ao emitir uma nota** (homologação, worker)')
    expect(text).toContain(`Venda ou mensagem: \`${saleId}\``)
    expect(text).toContain(`Loja: \`${companyId}\``)
    expect(text).toContain('<https://eibuddy.example.com/app/plataforma/filas>')
    expect(discord.requests[0]?.body).not.toMatch(/maria|529\.?982|1\.?234,56/i)
  })

  it('fila que nao e venda, nota ou cobranca nao avisa fora de producao', async () => {
    await failJob(QUEUES.lowStockDigest, {})
    expect(discord.texts()).toHaveLength(0)
  })
})
