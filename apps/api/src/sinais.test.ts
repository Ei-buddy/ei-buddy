import { randomUUID } from 'node:crypto'
import { Queue, Worker } from 'bullmq'
import { Redis } from 'ioredis'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  ATRASO_MAXIMO_MS,
  criarSinaisDasFilas,
  criarTaxaDeErros,
  JANELA_DE_FALHA_MS,
  MINIMO_DE_PEDIDOS,
} from './sinais.js'

/** O que o vigia de fora le no `/health` — RNF-061, NR-269. */

describe('taxa de erros', () => {
  it('acima de 2% em cinco minutos, e so com movimento que justifique', () => {
    let t = 0
    const taxa = criarTaxaDeErros(() => t)

    /* Um erro num sistema parado nao e "taxa alta". */
    taxa.contar(500)
    expect(taxa.ler()).toBe('ok')

    for (let i = 1; i < MINIMO_DE_PEDIDOS; i += 1) taxa.contar(200)
    /* 1 em 50 = 2%, no limite. */
    expect(taxa.ler()).toBe('ok')
    taxa.contar(503)
    expect(taxa.ler()).toBe('alta')

    /* Erro de quem chamou (4xx) nao e nosso. */
    for (let i = 0; i < 60; i += 1) taxa.contar(404)
    expect(taxa.ler()).toBe('ok')

    for (let i = 0; i < 20; i += 1) taxa.contar(500)
    expect(taxa.ler()).toBe('alta')
    t = 6 * 60_000
    expect(taxa.ler()).toBe('ok')
  })
})

const REDIS_URL = process.env.REDIS_URL

describe.skipIf(!REDIS_URL)('sinais das filas no Redis', () => {
  const FILAS = [
    'invoice-issue',
    'service-invoice-issue',
    'service-invoice-check',
    'subscription-sweep',
  ]
  let connection: Redis
  let prefix: string
  let agora: number
  let sinais: ReturnType<typeof criarSinaisDasFilas>
  let workers: Worker[]

  beforeEach(() => {
    connection = new Redis(REDIS_URL!, { maxRetriesPerRequest: null })
    prefix = `teste-sinais-${randomUUID()}`
    agora = Date.now()
    sinais = criarSinaisDasFilas(connection, { prefix, agora: () => agora })
    workers = []
  })

  afterEach(async () => {
    await Promise.all(workers.map((w) => w.close()))
    await sinais.fechar()
    for (const nome of FILAS) {
      const fila = new Queue(nome, { connection, prefix })
      await fila.obliterate({ force: true })
      await fila.close()
    }
    await connection.quit()
  })

  /** Sobe um worker em cada fila; `falha` faz todo job falhar de vez. */
  async function subirWorkers(filas = FILAS, falha = false) {
    for (const nome of filas) {
      const w = new Worker(
        nome,
        async () => {
          if (falha) throw new Error('x')
        },
        { connection, prefix },
      )
      await w.waitUntilReady()
      workers.push(w)
    }
  }

  it('sem worker nenhum, "parado"; com todos, "ok"', async () => {
    expect((await sinais.ler()).worker).toBe('parado')
    await subirWorkers()
    agora += 60_000
    expect(await sinais.ler()).toEqual({ worker: 'ok', filas: 'ok' })
  })

  it('uma fila sem worker ja e "parado"', async () => {
    await subirWorkers(FILAS.slice(0, 3))
    expect((await sinais.ler()).worker).toBe('parado')
  })

  it('pedido esperando ha mais de cinco minutos: "atrasadas"', async () => {
    const fila = new Queue('invoice-issue', { connection, prefix })
    await fila.add('velho', {}, { timestamp: agora - ATRASO_MAXIMO_MS - 1_000 })
    /* O mais novo nao esconde o mais velho. */
    await fila.add('novo', {}, { timestamp: agora })
    expect((await sinais.ler()).filas).toBe('atrasadas')
    await fila.close()
  })

  it('falha da ultima hora: "falhando"; a antiga ja foi vista', async () => {
    const fila = new Queue('invoice-issue', { connection, prefix })
    await fila.add('x', {}, { attempts: 1, removeOnFail: false })
    await subirWorkers(FILAS, true)
    for (let i = 0; i < 50 && (await fila.getFailedCount()) === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 50))
    }
    agora = Date.now()
    expect(await sinais.ler()).toEqual({ worker: 'ok', filas: 'falhando' })
    agora += JANELA_DE_FALHA_MS + 60_000
    expect((await sinais.ler()).filas).toBe('ok')
    await fila.close()
  })
})
