import { isDigestOverdue } from '@na-regua/core'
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
 * do minuto cheio, em que todo mundo dispara junto, menos o resumo do time: a FR-012
 * pede 8h em ponto.
 */
export const FUSO = 'America/Sao_Paulo'

/**
 * Seis tentativas em duas horas e meia (5, 10, 20, 40 e 80 minutos). A espera do
 * padrao soma 75 segundos, e uma queda do Discord dura mais que isso. A primeira
 * espera passa dos 3 minutos da reserva de envio (`weekly-digest-log.ts`).
 */
const WEEKLY_DIGEST_OPTS: JobsOptions = {
  attempts: 6,
  backoff: { type: 'exponential', delay: 5 * 60_000 },
}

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
  /* A cada dois minutos: a loja espera por esta nota. Sem nada parado, e uma
     consulta so. A volta seguinte ja e a nova tentativa, como na guarda do XML. */
  {
    fila: QUEUES.invoiceResume,
    cron: '*/2 * * * *',
    opts: { attempts: 1, removeOnComplete: { count: 30 }, removeOnFail: { age: 7 * 24 * 3600 } },
  },
  { fila: QUEUES.weeklyDigest, cron: '0 8 * * 1', opts: WEEKLY_DIGEST_OPTS },
]

/**
 * O id do agendamento. Fixo: subir de novo atualiza, em vez de criar outro. O
 * sufixo e so um nome (a do XML roda de hora em hora): muda-lo deixaria o
 * agendamento antigo rodando junto no Redis de producao.
 */
export const idDoAgendamento = (fila: QueueName): string => `${fila}-diaria`

/** O disparo venceu com o worker parado, e o job dele ainda espera na fila. */
async function esperaPeloDisparoVencido(
  queue: Queue,
  fila: QueueName,
  cron: string,
): Promise<boolean> {
  const id = idDoAgendamento(fila)
  const atual = await queue.getJobScheduler(id)
  if (atual?.next === undefined || atual.next > Date.now()) return false
  /* O horario mudou neste deploy: vale o novo. */
  if (atual.pattern !== cron || atual.tz !== FUSO) return false
  /* Sem o job, so registrar de novo faz a rotina voltar a existir. */
  return (await queue.getJob(`repeat:${id}:${atual.next}`)) !== undefined
}

/**
 * Registra os agendamentos no Redis. Idempotente: cada deploy reinicia o
 * worker, e um agendamento novo por deploy rodaria a varredura varias vezes.
 *
 * O disparo que venceu com o worker parado fica como esta — TRI-027. Registrar
 * por cima dele o trocaria pelo proximo, e a rotina diaria perderia o dia. O
 * worker que sobe o pega na hora, e o BullMQ marca o seguinte sozinho.
 */
export async function registrarAgenda(filas: ReadonlyMap<QueueName, Queue>): Promise<void> {
  for (const { fila, cron, opts } of AGENDA) {
    const queue = filas.get(fila)
    if (queue === undefined) throw new Error(`Fila desconhecida na agenda: ${fila}`)
    if (await esperaPeloDisparoVencido(queue, fila, cron)) continue
    await queue.upsertJobScheduler(
      idDoAgendamento(fila),
      { pattern: cron, tz: FUSO },
      { name: fila, data: {}, ...(opts === undefined ? {} : { opts }) },
    )
  }
}

/**
 * O worker que sobe na segunda depois das 8h pede o resumo na hora — NR-406. Vale
 * para o Redis que nunca teve a agenda: o disparo que ja existia espera sozinho.
 *
 * Pede sempre, sem saber se ele ja saiu: quem impede a repeticao e a memoria do
 * envio, a mesma que vale entre dois workers.
 */
export async function enqueueOverdueDigest(
  queue: Pick<Queue, 'add'> | undefined,
  now: Date,
): Promise<boolean> {
  if (queue === undefined || !isDigestOverdue(now, FUSO)) return false
  await queue.add(QUEUES.weeklyDigest, {}, WEEKLY_DIGEST_OPTS)
  return true
}
