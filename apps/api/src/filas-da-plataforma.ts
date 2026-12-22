import { type NomeDeFila, ROTULO_DA_FILA } from '@na-regua/contracts'
import type { PlatformQueues } from '@na-regua/core'
import { type Job, Queue } from 'bullmq'
import type { Redis } from 'ioredis'

/** Quantas falhas por fila a tela mostra. A contagem diz o total. */
export const FALHAS_POR_FILA = 50
/** O bastante para o motivo; o resto esta no log do servidor. */
const LIMITE_DO_MOTIVO = 400

/**
 * As filas do worker, para a Plataforma — RNF-062, NR-275.
 *
 * Le e reprocessa pelo BullMQ, com o nome da fila no Redis: um app nao importa
 * o outro. A lista de nomes mora em `contracts`, e o worker confere que nenhuma
 * fila dele falta nela.
 */
export function criarFilasDaPlataforma(
  connection: Redis,
  /** So o teste muda: um prefixo proprio nunca encosta na fila de ninguem. */
  opcoes: { readonly prefix?: string } = {},
): PlatformQueues & { fechar(): Promise<void> } {
  const filas = new Map<NomeDeFila, Queue>(
    (Object.keys(ROTULO_DA_FILA) as NomeDeFila[]).map((nome) => {
      const fila = new Queue(nome, { connection, ...opcoes })
      /* Sem ouvinte, o `error` da conexao duplicada derruba o processo — ver
         `invoice-queue.ts`. Quem conta o Redis fora do ar e o `/health`. */
      fila.on('error', () => {})
      return [nome, fila]
    }),
  )

  /** So o que esta entre os que FALHARAM: um id qualquer nao reinicia job vivo. */
  async function falho(nome: NomeDeFila, id: string): Promise<Job | null> {
    const job = await filas.get(nome)!.getJob(id)
    return job !== undefined && (await job.isFailed()) ? job : null
  }

  return {
    overview: async () => {
      const lidas = await Promise.all(
        [...filas].map(async ([name, fila]) => {
          const [contagem, falhas] = await Promise.all([
            fila.getJobCounts('waiting', 'active', 'delayed', 'failed'),
            fila.getFailed(0, FALHAS_POR_FILA - 1),
          ])
          return {
            fila: {
              name,
              label: ROTULO_DA_FILA[name],
              waiting: contagem.waiting ?? 0,
              active: contagem.active ?? 0,
              delayed: contagem.delayed ?? 0,
              failed: contagem.failed ?? 0,
            },
            falhas: falhas.map((job) => ({
              queue: name,
              queueLabel: ROTULO_DA_FILA[name],
              id: String(job.id),
              companyId: empresaDo(job),
              reason: (job.failedReason ?? 'Sem motivo registrado.').slice(0, LIMITE_DO_MOTIVO),
              attempts: job.attemptsMade,
              failedAt:
                job.finishedOn === undefined ? null : new Date(job.finishedOn).toISOString(),
            })),
          }
        }),
      )
      return {
        queues: lidas.map((l) => l.fila),
        failed: lidas
          .flatMap((l) => l.falhas)
          .sort((a, b) => (b.failedAt ?? '').localeCompare(a.failedAt ?? '')),
      }
    },

    retry: async (nome, id) => {
      const job = await falho(nome, id)
      if (job === null) return false
      await job.retry('failed')
      return true
    },

    discard: async (nome, id) => {
      const job = await falho(nome, id)
      if (job === null) return false
      await job.remove()
      return true
    },

    fechar: async () => {
      await Promise.all([...filas.values()].map((f) => f.close()))
    },
  }
}

function empresaDo(job: Job): string | null {
  const companyId = (job.data as { companyId?: unknown } | null)?.companyId
  return typeof companyId === 'string' ? companyId : null
}
