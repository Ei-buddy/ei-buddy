import { ROTULO_DA_FILA } from '@na-regua/contracts'
import { Queue, Worker } from 'bullmq'
import { Redis } from 'ioredis'
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENDA, idDoAgendamento, registrarAgenda } from './agenda.js'
import { consumidorDe } from './consumers/index.js'
import { QUEUES, type QueueName } from './queues.js'

/**
 * A agenda do worker — NR-262.
 *
 * Ate aqui a varredura da mensalidade tinha consumidor, testes e NENHUM
 * agendamento: nunca rodava. Este arquivo prova que ela esta agendada, uma vez
 * so, e no horario certo.
 */
describe('agenda', () => {
  it.each([
    QUEUES.subscriptionSweep,
    QUEUES.lowStockDigest,
    QUEUES.conversationPurge,
    QUEUES.invoiceResume,
  ])('%s esta agendada', (fila) => expect(AGENDA.map((a) => a.fila)).toContain(fila))

  /* Mandar cobranca ao cliente dos outros sem ninguem pedir e decisao do
     lojista. Ligar isto por engano manda mensagem de verdade. */
  it('a cobranca automatica continua desligada', () => {
    expect(AGENDA.map((a) => a.fila)).not.toContain(QUEUES.chargeOverdue)
  })

  /* A Plataforma mostra as falhas por esta lista — RNF-062. Fila que falta nela
     falha em silencio. */
  it('toda fila tem nome na tela da Plataforma', () => {
    expect(Object.keys(ROTULO_DA_FILA).sort()).toEqual(Object.values(QUEUES).sort())
  })

  it('tudo o que esta na agenda tem quem consuma', () => {
    for (const { fila } of AGENDA) expect(consumidorDe(fila), fila).toBeDefined()
  })

  it('fila que nao existe e erro, e nao silencio', async () => {
    await expect(registrarAgenda(new Map())).rejects.toThrow(/Fila desconhecida/u)
  })
})

const REDIS_URL = process.env.REDIS_URL

/* Contra um Redis de verdade: o que interessa e o que o BullMQ grava la. */
describe.skipIf(!REDIS_URL)('agenda no Redis', () => {
  afterEach(() => vi.useRealTimers())

  const DIA_MS = 24 * 3_600_000

  /** Todas as filas da agenda, como no worker de verdade. */
  async function comFilas(
    prova: (args: {
      filas: Map<QueueName, Queue>
      varredura: Queue
      connection: Redis
      prefix: string
    }) => Promise<void>,
  ) {
    const connection = new Redis(REDIS_URL!, { maxRetriesPerRequest: null })
    /* Prefixo proprio: nunca encosta na fila de quem esta desenvolvendo. */
    const prefix = `teste-agenda-${randomUUID()}`
    const filas = new Map<QueueName, Queue>(
      AGENDA.map(({ fila }) => [fila, new Queue(fila, { connection, prefix })]),
    )
    try {
      await prova({ filas, varredura: filas.get(QUEUES.subscriptionSweep)!, connection, prefix })
    } finally {
      for (const f of filas.values()) {
        await f.obliterate({ force: true })
        await f.close()
      }
      await connection.quit()
    }
  }

  const registrarHaDias = async (filas: Map<QueueName, Queue>, dias: number) => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - dias * DIA_MS })
    await registrarAgenda(filas)
    vi.useRealTimers()
  }

  it('subir o worker duas vezes deixa UM agendamento, as 7h17 de Brasilia', () =>
    comFilas(async ({ filas, varredura }) => {
      await registrarAgenda(filas)
      await registrarAgenda(filas)

      const agendados = await varredura.getJobSchedulers()
      expect(agendados).toHaveLength(1)
      expect(agendados[0]).toMatchObject({
        key: idDoAgendamento(QUEUES.subscriptionSweep),
        pattern: '17 7 * * *',
        tz: 'America/Sao_Paulo',
      })
      /* Brasilia nao tem mais horario de verao: 7h17 la e 10h17 em UTC. */
      const proximo = new Date(agendados[0]!.next!)
      expect([proximo.getUTCHours(), proximo.getUTCMinutes()]).toEqual([10, 17])
      expect(await varredura.getDelayedCount()).toBe(1)
    }))

  it('o disparo vencido com o worker parado sai quando ele volta, uma vez — TRI-027', () =>
    comFilas(async ({ filas, varredura, connection, prefix }) => {
      await registrarHaDias(filas, 3)
      /* Dois workers subindo juntos, ou dois deploys seguidos. */
      await registrarAgenda(filas)
      await registrarAgenda(filas)

      const rodou = vi.fn()
      const worker = new Worker(QUEUES.subscriptionSweep, async () => void rodou(), {
        connection,
        prefix,
      })
      try {
        await vi.waitFor(() => expect(rodou).toHaveBeenCalled(), { timeout: 5_000 })
        await vi.waitFor(async () => expect(await varredura.getCompletedCount()).toBe(1))
      } finally {
        await worker.close()
      }

      /* E o de amanha ja esta marcado. */
      const [agendado] = await varredura.getJobSchedulers()
      expect(agendado!.next).toBeGreaterThan(Date.now())
      expect(await varredura.getDelayedCount()).toBe(1)
      expect(rodou).toHaveBeenCalledTimes(1)
    }))

  it('sem o job do disparo vencido, registrar de novo traz a rotina de volta', () =>
    comFilas(async ({ filas, varredura, connection }) => {
      await registrarHaDias(filas, 3)
      const [perdido] = await varredura.getJobSchedulers()
      const chave = varredura.toKey(`repeat:${perdido!.key}:${perdido!.next}`)
      await connection.del(chave)
      await connection.zrem(varredura.toKey('delayed'), chave.slice(varredura.toKey('').length))

      await registrarAgenda(filas)
      const [agendado] = await varredura.getJobSchedulers()
      expect(agendado!.next).toBeGreaterThan(Date.now())
      expect(await varredura.getDelayedCount()).toBe(1)
    }))
})
