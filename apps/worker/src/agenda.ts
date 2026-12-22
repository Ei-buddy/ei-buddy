import type { JobsOptions, Queue } from 'bullmq'
import { QUEUES, type QueueName } from './queues.js'

/**
 * O que roda sozinho, e quando — NR-262.
 *
 * As filas `charge-overdue`, `conversation-purge` e `subscription-sweep` tinham
 * consumidor desde o comeco e NINGUEM as enfileirava: a varredura da
 * mensalidade existia, com testes, e nunca rodava. Com a cobranca ligada, o
 * teste gratis nao acabaria e a loja atrasada nunca seria avisada.
 *
 * `charge-overdue` continua fora: mandar cobranca sozinho ao cliente dos outros
 * e decisao do lojista, e nao nossa. O expurgo da conversa entrou na NR-272: a
 * decisao ja estava tomada (30 dias, ADR-0016), e o que faltava era rodar.
 *
 * O horario e de Brasilia. O que vira e-mail sai cedo o bastante para o lojista
 * ler antes de abrir a loja; o que so mexe no banco sai de madrugada. Tudo fora
 * do minuto cheio, em que todo mundo dispara junto.
 */
const FUSO = 'America/Sao_Paulo'

type Agendamento = {
  readonly fila: QueueName
  readonly cron: string
  /** Ausente = o padrao das filas (cinco tentativas, falha guardada para sempre). */
  readonly opts?: JobsOptions
}

export const AGENDA: readonly Agendamento[] = [
  { fila: QUEUES.subscriptionSweep, cron: '17 7 * * *' },
  { fila: QUEUES.lowStockDigest, cron: '29 7 * * *' },
  { fila: QUEUES.conversationPurge, cron: '41 4 * * *' },
  /* De hora em hora: o XML e guarda legal, e nao pode depender de a conta no
     provedor continuar de pe ate a noite. Sem nota nova, e uma consulta por
     loja num indice vazio. */
  {
    fila: QUEUES.invoiceXmlArchive,
    cron: '43 * * * *',
    /* A volta seguinte JA e a nova tentativa. E o que falhou fica uma semana, e
       nao para sempre: a pendencia mora na nota, e nao no job. */
    opts: { attempts: 1, removeOnComplete: { count: 48 }, removeOnFail: { age: 7 * 24 * 3600 } },
  },
]

/**
 * O id do agendamento. Fixo: subir de novo atualiza, em vez de criar outro. O
 * sufixo e so um nome (a do XML roda de hora em hora): muda-lo deixaria o
 * agendamento antigo rodando junto no Redis de producao.
 */
export const idDoAgendamento = (fila: QueueName): string => `${fila}-diaria`

/**
 * Registra os agendamentos no Redis. Idempotente: cada deploy reinicia o
 * worker, e um agendamento novo por deploy rodaria a varredura varias vezes.
 *
 * O worker fora do ar na hora marcada nao perde o dia: o BullMQ guarda o
 * proximo disparo no Redis, e ele roda quando o worker volta.
 */
export async function registrarAgenda(filas: ReadonlyMap<QueueName, Queue>): Promise<void> {
  for (const { fila, cron, opts } of AGENDA) {
    const queue = filas.get(fila)
    if (queue === undefined) throw new Error(`Fila desconhecida na agenda: ${fila}`)
    await queue.upsertJobScheduler(
      idDoAgendamento(fila),
      { pattern: cron, tz: FUSO },
      { name: fila, data: {}, ...(opts === undefined ? {} : { opts }) },
    )
  }
}
