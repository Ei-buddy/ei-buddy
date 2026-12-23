import { motivoDoErro } from '@na-regua/contracts'
import { loadWorkerEnv } from '@na-regua/env'
import { FLUSH_TIMEOUT_MS, reportCrashes, withTeamAlerts } from '@na-regua/observability/node'
import { Queue, Worker } from 'bullmq'
import { Redis } from 'ioredis'
import { AGENDA, enqueueOverdueDigest, registrarAgenda } from './agenda.js'
import {
  buildErrorReporting,
  buildPerformanceMonitor,
  buildTeamAlerts,
  buildUsageRecording,
  montarDeps,
} from './composition.js'
import { consumidorDe, filasSemConsumidor } from './consumers/index.js'
import { onJobFailed } from './failed-job.js'
import { log, safeUrl } from './logging.js'
import { DEFAULT_JOB_OPTIONS, QUEUES, type QueueName } from './queues.js'

/**
 * Validado no topo do processo, antes de qualquer conexao — NR-006. Antes
 * disso, REDIS_URL ausente caia de volta para 'redis://localhost:6379' sem
 * avisar: inofensivo em dev, perigoso se a mesma falta acontecer fora dele.
 */
const env = loadWorkerEnv()

/* Spec 014. Antes das filas, para nenhum job falhar sem ter a quem relatar. */
const sentry = await buildErrorReporting()
const connection = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null })
const teamAlerts = buildTeamAlerts(sentry, connection)
const errorReporting = withTeamAlerts(sentry, teamAlerts)
reportCrashes(errorReporting, (erro) =>
  log('error', 'o worker caiu', {
    motivo: motivoDoErro(erro),
    stack: erro instanceof Error ? erro.stack : undefined,
  }),
)
if (sentry.offReason !== undefined) {
  /* Sem chave e o esperado fora do servidor; chave que nao liga e aviso. */
  log(env.SENTRY_DSN === undefined ? 'info' : 'warn', 'envio de erros desligado', {
    motivo: sentry.offReason,
  })
}
if (teamAlerts.offReason !== undefined) {
  log(
    env.DISCORD_ALERTS_WEBHOOK_URL === undefined ? 'info' : 'warn',
    'alertas no Discord desligados',
    { motivo: teamAlerts.offReason },
  )
}

const performanceMonitor = await buildPerformanceMonitor(connection)
if (performanceMonitor.tracesOffReason !== undefined) {
  log(env.SENTRY_DSN === undefined ? 'info' : 'warn', 'tracos desligados', {
    motivo: performanceMonitor.tracesOffReason,
  })
}

const usageRecording = await buildUsageRecording()
if (usageRecording.offReason !== undefined) {
  log(env.USAGE_EVENTS_ENABLED ? 'warn' : 'info', 'eventos de uso desligados', {
    motivo: usageRecording.offReason,
  })
}

const queues = new Map<QueueName, Queue>()
const workers: Worker[] = []

for (const name of Object.values(QUEUES)) {
  queues.set(name, new Queue(name, { connection, defaultJobOptions: DEFAULT_JOB_OPTIONS }))
}

/* Depois de as filas existirem: o enfileirador da varredura precisa delas. */
const deps = montarDeps(queues, connection, usageRecording.recorder)

for (const name of Object.values(QUEUES)) {
  const worker = new Worker(
    name,
    async (job) => {
      const consumir = consumidorDe(name)

      if (consumir === undefined) {
        /* Fila sem consumidor registrado. Dizer isso e diferente de fingir que
           processou — ver o comentario em consumers/index.ts. */
        log('warn', 'job recebido em fila sem consumidor', { queue: name, jobId: job.id })
        return { outcome: 'sem-consumidor' }
      }

      const r = await performanceMonitor.runJob(
        { queue: name, attempt: job.attemptsMade + 1, parent: job.opts.telemetry?.metadata },
        () => consumir(deps, job.data),
      )

      /* O desfecho vai para o log SEMPRE, inclusive quando e 'rejected': job
         concluido sem dizer o que aconteceu faz uma nota autorizada e uma
         recusada desaparecerem no mesmo silencio. */
      log('info', 'job concluido', {
        queue: name,
        jobId: job.id,
        attempt: job.attemptsMade + 1,
        ...r,
      })

      return r
    },
    { connection, concurrency: 5 },
  )

  worker.on('failed', onJobFailed(name, errorReporting.reporter))

  workers.push(worker)
}

/* `safeUrl` e nao `env.REDIS_URL`: a URL carrega usuario e senha — RNF-022. */
connection.on('ready', () => log('info', 'conectado ao Redis', { redis: safeUrl(env.REDIS_URL) }))
connection.on('error', (erro: Error) => log('error', 'falha no Redis', { error: erro.message }))

log('info', 'worker iniciado', {
  queues: Object.values(QUEUES),
  /* Explicito na subida: fila sem consumidor e coisa que se descobre agora ou
     no dia em que alguem pergunta por que nada aconteceu. */
  semConsumidor: filasSemConsumidor(),
})

/* Falhar aqui nao derruba o worker: a nota fiscal e o WhatsApp nao dependem da
   agenda. Mas aparece como ERRO, porque varredura que nao foi agendada e loja
   que nao e avisada — e foi em silencio que ela ficou sem agenda ate a NR-262. */
registrarAgenda(queues)
  .then(() => log('info', 'agenda registrada', { jobs: AGENDA }))
  .then(() => enqueueOverdueDigest(queues.get(QUEUES.weeklyDigest), new Date()))
  .catch((erro: unknown) => {
    log('error', 'agenda nao registrada', { motivo: motivoDoErro(erro), jobs: AGENDA })
    errorReporting.reporter.report(erro)
  })

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void (async () => {
      log('info', `${signal} recebido, encerrando`)
      await Promise.allSettled(workers.map((w) => w.close()))
      await Promise.allSettled([...queues.values()].map((q) => q.close()))
      /* Antes de fechar o Redis, onde o tempo e gravado. */
      await Promise.all([
        performanceMonitor.close(FLUSH_TIMEOUT_MS),
        usageRecording.close(FLUSH_TIMEOUT_MS),
      ])
      await connection.quit()
      await errorReporting.reporter.flush(FLUSH_TIMEOUT_MS)
      process.exit(0)
    })()
  })
}
