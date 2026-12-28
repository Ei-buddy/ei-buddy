import { randomUUID } from 'node:crypto'
import type { IssueInvoiceRequest } from '@na-regua/contracts'
import { Queue, Worker } from 'bullmq'
import { Redis } from 'ioredis'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createInvoiceQueue } from './invoice-queue.js'

/**
 * A fila de emissao contra um Redis de verdade — NR-265.
 *
 * O defeito que isto guarda era silencioso: o BullMQ ignora um id repetido sem
 * dizer nada, e o pedido novo da nota recusada sumia. So o Redis mostra.
 */
const REDIS_URL = process.env.REDIS_URL
const FILA = 'invoice-issue'

const pedido = (saleId: string): IssueInvoiceRequest => ({
  companyId: 'empresa-1',
  saleId,
  series: 1,
  items: [
    {
      productId: 'p1',
      description: 'Cafe',
      quantity: 1,
      unitPriceCents: 1990,
      unitOfMeasure: 'un',
      ncm: '09011110',
      cfop: '5102',
      taxSituationCode: '102',
    },
  ],
  payments: [{ method: 'cash', amountCents: 1990 }],
  requestedAt: '2026-12-22T12:00:00.000Z',
})

describe.skipIf(!REDIS_URL)('fila de emissao no Redis', () => {
  let connection: Redis
  let prefix: string
  let observador: Queue

  beforeEach(() => {
    connection = new Redis(REDIS_URL!, { maxRetriesPerRequest: null })
    prefix = `teste-emissao-${randomUUID()}`
    observador = new Queue(FILA, { connection, prefix })
  })

  afterEach(async () => {
    await observador.obliterate({ force: true })
    await observador.close()
    await connection.quit()
  })

  /** Consome UM job com o desfecho pedido e espera ele terminar. */
  async function consumir(desfecho: 'conclui' | 'falha'): Promise<unknown> {
    const worker = new Worker(
      FILA,
      async () => {
        if (desfecho === 'falha') throw new Error('Focus fora do ar')
        return { outcome: 'rejected' }
      },
      { connection, prefix },
    )
    try {
      return await new Promise((resolve) => {
        worker.once('completed', (job) => resolve(job.data))
        worker.once('failed', (job) => resolve(job?.data))
      })
    } finally {
      await worker.close()
    }
  }

  it('dois cliques seguidos sao um pedido so', async () => {
    const fila = createInvoiceQueue(connection, 'homologacao', { prefix })
    const as = (instante: string) => fila.enqueue({ ...pedido('v1'), requestedAt: instante })
    const juntos = await Promise.all([
      as('2026-12-22T12:00:00.000Z'),
      as('2026-12-22T12:00:00.150Z'),
    ])
    const depois = await as('2026-12-22T12:00:01.000Z')
    expect(await observador.getWaitingCount()).toBe(1)
    /* So um dos tres entrou, e e so ele que conta como nota pedida — NR-413. */
    expect([...juntos, depois].filter(Boolean)).toHaveLength(1)
  })

  it('a nota recusada (job concluido) pode ser pedida de novo na hora', async () => {
    const fila = createInvoiceQueue(connection, 'homologacao', { prefix })
    await fila.enqueue(pedido('v2'))
    await consumir('conclui')
    expect(await observador.getCompletedCount()).toBe(1)

    const entrou = await fila.enqueue({
      ...pedido('v2'),
      requestedAt: '2026-12-22T12:05:00.000Z',
    })
    expect(entrou).toBe(true)
    expect(await observador.getWaitingCount()).toBe(1)
    /* E e o pedido NOVO, com a correcao, que o worker recebe. */
    expect(await consumir('conclui')).toMatchObject({ requestedAt: '2026-12-22T12:05:00.000Z' })
  })

  it('a que falhou de vez tambem: antes ficava presa para sempre', async () => {
    const fila = createInvoiceQueue(connection, 'homologacao', { prefix })
    await fila.enqueue(pedido('v3'))
    const [job] = await observador.getWaiting()
    /* Ultima tentativa: depois dela o BullMQ guarda o job como falho. */
    await job!.remove()
    await observador.add(FILA, pedido('v3'), { jobId: job!.id!, attempts: 1, removeOnFail: false })
    await consumir('falha')
    expect(await observador.getFailedCount()).toBe(1)

    await fila.enqueue(pedido('v3'))
    expect(await observador.getWaitingCount()).toBe(1)
    expect(await observador.getFailedCount()).toBe(0)
  })

  it('o pedido leva o ambiente, e o de um nao segura o do outro — NR-264', async () => {
    await createInvoiceQueue(connection, 'homologacao', { prefix }).enqueue(pedido('v4'))
    await createInvoiceQueue(connection, 'producao', { prefix }).enqueue(pedido('v4'))
    const ambientes = (await observador.getWaiting()).map((j) => j.data.environment).sort()
    expect(ambientes).toEqual(['homologacao', 'producao'])
  })
})
