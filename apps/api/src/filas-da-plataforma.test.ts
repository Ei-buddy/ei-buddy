import { randomUUID } from 'node:crypto'
import { Queue, Worker } from 'bullmq'
import { Redis } from 'ioredis'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { criarFilasDaPlataforma } from './filas-da-plataforma.js'

const REDIS_URL = process.env.REDIS_URL

/**
 * Contra um Redis de verdade: o que a tela promete ("tentar de novo") quem
 * cumpre e o BullMQ, e um falso aqui provaria so que chamamos uma funcao.
 */
describe.skipIf(!REDIS_URL)('fila de descarte no Redis — RNF-062', () => {
  const prefix = `teste-descarte-${randomUUID()}`
  let connection: Redis
  let emissao: Queue
  let worker: Worker
  let filas: ReturnType<typeof criarFilasDaPlataforma>
  /** Enquanto verdadeiro, todo pedido falha — a Focus fora do ar. */
  let quebrado = true

  const ate = async (condicao: () => Promise<boolean>) => {
    for (let i = 0; i < 100; i++) {
      if (await condicao()) return
      await new Promise((ok) => setTimeout(ok, 50))
    }
    throw new Error('nao aconteceu a tempo')
  }

  beforeAll(async () => {
    connection = new Redis(REDIS_URL!, { maxRetriesPerRequest: null })
    emissao = new Queue('invoice-issue', { connection, prefix })
    worker = new Worker(
      'invoice-issue',
      async () => {
        if (quebrado) throw new Error(`Focus fora do ar ${'x'.repeat(1000)}`)
        return 'emitida'
      },
      { connection, prefix },
    )
    worker.on('error', () => {})
    filas = criarFilasDaPlataforma(connection, { prefix })

    for (const id of ['nota-1', 'nota-2']) {
      await emissao.add('invoice-issue', { companyId: 'emp-1' }, { jobId: id, removeOnFail: false })
    }
    await ate(async () => (await emissao.getFailedCount()) === 2)
  }, 30_000)

  afterAll(async () => {
    await worker?.close()
    await filas?.fechar()
    await emissao?.obliterate({ force: true })
    await emissao?.close()
    await connection?.quit()
  })

  it('mostra o que falhou, de que loja e por que, sem despejar o texto inteiro', async () => {
    const r = await filas.overview()
    expect(r.queues.find((q) => q.name === 'invoice-issue')).toMatchObject({
      label: 'NFC-e: emissão',
      failed: 2,
      waiting: 0,
    })
    expect(r.failed.map((f) => f.id).sort()).toEqual(['nota-1', 'nota-2'])
    expect(r.failed[0]).toMatchObject({ companyId: 'emp-1', attempts: 1 })
    expect(r.failed[0]!.reason).toMatch(/^Focus fora do ar/)
    expect(r.failed[0]!.reason.length).toBeLessThanOrEqual(400)
    expect(Date.parse(r.failed[0]!.failedAt!)).toBeGreaterThan(0)
  })

  it('tentar de novo faz o worker trabalhar, e o pedido sai da lista', async () => {
    quebrado = false
    expect(await filas.retry('invoice-issue', 'nota-1')).toBe(true)
    await ate(async () => (await emissao.getJob('nota-1'))!.isCompleted())
    expect((await filas.overview()).failed.map((f) => f.id)).toEqual(['nota-2'])
  })

  it('so mexe no que FALHOU: concluido e inexistente ficam como estao', async () => {
    expect(await filas.retry('invoice-issue', 'nota-1')).toBe(false)
    expect(await filas.discard('invoice-issue', 'nota-1')).toBe(false)
    expect(await filas.retry('invoice-issue', 'nunca-existiu')).toBe(false)
    expect(await (await emissao.getJob('nota-1'))!.isCompleted()).toBe(true)
  })

  it('descartar tira da lista sem rodar', async () => {
    expect(await filas.discard('invoice-issue', 'nota-2')).toBe(true)
    expect(await emissao.getJob('nota-2')).toBeUndefined()
    expect((await filas.overview()).failed).toEqual([])
  })
})
