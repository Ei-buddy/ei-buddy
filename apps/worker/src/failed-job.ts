import type { ErrorReporter } from '@na-regua/observability'
import type { Job } from 'bullmq'
import { camposDaFalha, log } from './logging.js'
import { DEFAULT_JOB_OPTIONS, type QueueName } from './queues.js'
import { ehPermanente, nivelDaFalha } from './retry.js'

/** Campo do payload que pode identificar a loja ou o registro. */
function campo(dados: unknown, nome: string): string | undefined {
  const valor = (dados as Record<string, unknown> | null | undefined)?.[nome]
  return typeof valor === 'string' ? valor : undefined
}

/**
 * O que fazer quando um job falha — RNF-062 e spec 014.
 *
 * Toda falha vai para o log, identificada. So a que PAROU de tentar vai para o
 * Sentry: tentativa intermediaria se resolve sozinha, e avisar dela ensina a
 * ignorar o aviso.
 */
export function onJobFailed(
  queue: QueueName,
  reporter: ErrorReporter,
): (job: Job | undefined, erro: Error) => void {
  return (job, erro) => {
    /* O BullMQ soma a tentativa ANTES de emitir `failed`: na primeira falha ja
       vem 1. Somar de novo fazia o log chamar a quarta tentativa de descarte. */
    const tentativa = job?.attemptsMade ?? 1
    const maxTentativas = job?.opts.attempts ?? DEFAULT_JOB_OPTIONS.attempts
    const permanente = ehPermanente(erro)

    log(
      nivelDaFalha({ tentativa, maxTentativas }, erro),
      permanente ? 'job descartado sem retentar' : 'job falhou',
      {
        queue,
        jobId: job?.id,
        attempt: tentativa,
        maxAttempts: maxTentativas,
        /* O descarte precisa ser encontravel no log agregado — RNF-062. */
        descartado: permanente || tentativa >= maxTentativas,
        permanente,
        ...camposDaFalha(erro, job?.data),
      },
    )

    /* `finishedOn` e o BullMQ dizendo que o job foi mesmo para as falhas. Sem
       job, ele sumiu do Redis: tambem nao havera outra tentativa. */
    const parouDeTentar = job === undefined || job.finishedOn !== undefined
    if (!parouDeTentar) return

    reporter.report(erro, {
      queue,
      attempt: tentativa,
      maxAttempts: maxTentativas,
      jobRef: campo(job?.data, 'saleId') ?? campo(job?.data, 'id'),
      companyId: campo(job?.data, 'companyId'),
    })
  }
}
