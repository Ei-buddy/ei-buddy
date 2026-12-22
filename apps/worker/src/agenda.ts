import type { Queue } from 'bullmq'
import { QUEUES, type QueueName } from './queues.js'

/**
 * O que roda sozinho, e quando — NR-262.
 *
 * As filas `charge-overdue`, `conversation-purge` e `subscription-sweep` tinham
 * consumidor desde o comeco e NINGUEM as enfileirava: a varredura da
 * mensalidade existia, com testes, e nunca rodava. Com a cobranca ligada, o
 * teste gratis nao acabaria e a loja atrasada nunca seria avisada.
 *
 * So a varredura da mensalidade entra aqui por enquanto. As outras duas mexem
 * com dado de cliente — mandar cobranca e apagar conversa — e ligar qualquer
 * uma em producao e decisao de produto, e nao consequencia desta tarefa.
 *
 * O horario e de Brasilia: cedo o bastante para o lojista ler antes de abrir a
 * loja, e fora do minuto cheio, em que todo mundo dispara junto.
 */
const FUSO = 'America/Sao_Paulo'

export const AGENDA: readonly { readonly fila: QueueName; readonly cron: string }[] = [
  { fila: QUEUES.subscriptionSweep, cron: '17 7 * * *' },
]

/** O id do agendamento. Fixo: subir de novo atualiza, em vez de criar outro. */
export const idDoAgendamento = (fila: QueueName): string => `${fila}-diaria`

/**
 * Registra os agendamentos no Redis. Idempotente: cada deploy reinicia o
 * worker, e um agendamento novo por deploy rodaria a varredura varias vezes.
 *
 * O worker fora do ar na hora marcada nao perde o dia: o BullMQ guarda o
 * proximo disparo no Redis, e ele roda quando o worker volta.
 */
export async function registrarAgenda(filas: ReadonlyMap<QueueName, Queue>): Promise<void> {
  for (const { fila, cron } of AGENDA) {
    const queue = filas.get(fila)
    if (queue === undefined) throw new Error(`Fila desconhecida na agenda: ${fila}`)
    await queue.upsertJobScheduler(
      idDoAgendamento(fila),
      { pattern: cron, tz: FUSO },
      { name: fila, data: {} },
    )
  }
}
