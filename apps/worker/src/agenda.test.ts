import { ROTULO_DA_FILA } from '@na-regua/contracts'
import { Queue } from 'bullmq'
import { Redis } from 'ioredis'
import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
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
  it('subir o worker duas vezes deixa UM agendamento, as 7h17 de Brasilia', async () => {
    const connection = new Redis(REDIS_URL!, { maxRetriesPerRequest: null })
    /* Prefixo proprio: nunca encosta na fila de quem esta desenvolvendo. */
    const prefix = `teste-agenda-${randomUUID()}`
    const fila = new Queue(QUEUES.subscriptionSweep, { connection, prefix })
    /* Todas as filas da agenda existem no worker de verdade. */
    const filas = new Map<QueueName, Queue>(
      AGENDA.map(({ fila: nome }) => [
        nome,
        nome === QUEUES.subscriptionSweep ? fila : new Queue(nome, { connection, prefix }),
      ]),
    )

    try {
      await registrarAgenda(filas)
      await registrarAgenda(filas)

      const agendados = await fila.getJobSchedulers()
      expect(agendados).toHaveLength(1)
      expect(agendados[0]).toMatchObject({
        key: idDoAgendamento(QUEUES.subscriptionSweep),
        pattern: '17 7 * * *',
        tz: 'America/Sao_Paulo',
      })
      /* Brasilia nao tem mais horario de verao: 7h17 la e 10h17 em UTC. */
      const proximo = new Date(agendados[0]!.next!)
      expect([proximo.getUTCHours(), proximo.getUTCMinutes()]).toEqual([10, 17])
      expect(await fila.getDelayedCount()).toBe(1)
    } finally {
      for (const f of filas.values()) {
        await f.obliterate({ force: true })
        await f.close()
      }
      await connection.quit()
    }
  })
})
