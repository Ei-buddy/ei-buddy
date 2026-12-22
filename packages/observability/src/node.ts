import type { ErrorEvent, NodeOptions } from '@sentry/node'
import type { TeamAlerts } from './alerts/team-alerts.ts'
import { createBeforeSend } from './allowed-event.ts'
import { noopErrorReporter, type ErrorContext, type ErrorReporter } from './error-reporter.ts'
import { sentryOffReason } from './sentry-gate.ts'

/**
 * O Sentry dos processos Node (api e worker) — NR-301.
 *
 * Um `NodeClient` isolado, e nao `Sentry.init`. O `init` le o ambiente
 * (`SENTRY_TRACES_SAMPLE_RATE`, `SENTRY_SPOTLIGHT`...), instala integracoes que
 * copiam a requisicao e vira o cliente global que qualquer biblioteca alcanca.
 * Aqui so sai o que alguem mandou por `report`. Quem ligar o tracing (NR-307)
 * vai precisar do `init`, e ai rever o que passa a sair.
 */

type Transport = NonNullable<NodeOptions['transport']>

export type ErrorReporterConfig = {
  readonly service: 'api' | 'worker'
  readonly dsn: string | undefined
  readonly environment: string
  /** O commit que gerou a imagem (`DEPLOY_TAG`). */
  readonly release: string | undefined
  /** So para teste: o destino no lugar da rede. */
  readonly transport?: Transport
  /** So para teste: os operadores que a politica declara. */
  readonly declaredProcessors?: readonly string[]
}

export type ErrorReporting = {
  readonly reporter: ErrorReporter
  /** Por que nao esta enviando; ausente quando esta. */
  readonly offReason?: string
}

const NOTHING_COLLECTED = {
  userInfo: false,
  cookies: false,
  httpHeaders: false,
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  frameContextLines: 0,
} satisfies NodeOptions['dataCollection']

function toEvent(service: string, context: ErrorContext): ErrorEvent {
  const { level = 'error', userId, ...tags } = context
  return {
    type: undefined,
    level,
    tags: { service, ...tags },
    ...(userId === undefined ? {} : { user: { id: userId } }),
  }
}

/** Nunca lanca: sem Sentry, o processo sobe do mesmo jeito (FR-007). */
export async function createErrorReporter(config: ErrorReporterConfig): Promise<ErrorReporting> {
  const offReason = sentryOffReason(config, config.declaredProcessors)
  if (offReason !== undefined) return { reporter: noopErrorReporter, offReason }

  try {
    return { reporter: await createSentryReporter(config) }
  } catch {
    return { reporter: noopErrorReporter, offReason: 'o SDK do Sentry nao carregou' }
  }
}

async function createSentryReporter(config: ErrorReporterConfig): Promise<ErrorReporter> {
  /* So com chave: sem ela, ninguem paga a carga do SDK na subida. */
  const { NodeClient, Scope, defaultStackParser, makeNodeTransport } = await import('@sentry/node')

  const client = new NodeClient({
    dsn: config.dsn,
    environment: config.environment,
    release: config.release,
    transport: config.transport ?? makeNodeTransport,
    stackParser: defaultStackParser,
    integrations: [],
    beforeSend: createBeforeSend(defaultStackParser),
    dataCollection: NOTHING_COLLECTED,
    includeServerName: false,
    maxBreadcrumbs: 0,
    sendClientReports: false,
    enableRuntimeChannelInjection: false,
    traceLifecycle: 'static',
  })

  return {
    report: (error, context = {}) => {
      try {
        /* `captureEvent`, e nao `captureException`: o SDK nunca chega a montar
           um evento com a mensagem crua. */
        client.captureEvent(
          toEvent(config.service, context),
          { originalException: error },
          new Scope(),
        )
      } catch {
        /* O erro que importa ja esta no log de quem chamou. */
      }
    },
    flush: async (timeoutMs) => {
      try {
        await client.flush(timeoutMs)
      } catch {
        /* Idem: encerrar nao pode depender do Sentry. */
      }
    },
  }
}

/**
 * O mesmo erro para os dois destinos: o Sentry guarda, o Discord avisa — NR-305.
 * Um desligado nao desliga o outro.
 */
export function withTeamAlerts(sentry: ErrorReporting, alerts: TeamAlerts): ErrorReporting {
  const isAllOff = sentry.offReason !== undefined && alerts.offReason !== undefined
  return {
    reporter: {
      report: (error, context) => {
        sentry.reporter.report(error, context)
        alerts.reporter.report(error, context)
      },
      flush: async (timeoutMs) => {
        await Promise.all([sentry.reporter.flush(timeoutMs), alerts.reporter.flush(timeoutMs)])
      },
    },
    ...(isAllOff ? { offReason: `${sentry.offReason}; ${alerts.offReason}` } : {}),
  }
}

/** Quanto o encerramento espera pelo Sentry antes de seguir sem ele. */
export const FLUSH_TIMEOUT_MS = 2_000

export type CrashTarget = {
  readonly on: (event: 'uncaughtException', listener: (error: unknown) => void) => unknown
  readonly exit: (code: number) => void
}

/**
 * Erro que ninguem tratou, fora de requisicao e de job: envia e encerra.
 *
 * So se instala com o envio ligado. Sem isto o Node imprime e encerra na hora,
 * e o erro mais grave de todos seria o unico a nao chegar. Rejeicao de promessa
 * sem `catch` cai aqui tambem: o Node a converte em `uncaughtException`.
 */
export function reportCrashes(
  { reporter, offReason }: ErrorReporting,
  log: (error: unknown) => void,
  target: CrashTarget = process,
): void {
  if (offReason !== undefined) return

  target.on('uncaughtException', (error) => {
    log(error)
    reporter.report(error, { level: 'fatal' })
    void reporter.flush(FLUSH_TIMEOUT_MS).finally(() => target.exit(1))
  })
}

export { CRITICAL_QUEUES, CRITICAL_ROUTES, CRITICAL_TOOLS } from './alerts/critical-operations.ts'
export { createDiscordChannel, discordOffReason } from './alerts/discord-channel.ts'
export type { DeliveryResult, TeamChannel } from './alerts/discord-channel.ts'
export { createTeamAlerts } from './alerts/team-alerts.ts'
export type { TeamAlerts, TeamAlertsConfig } from './alerts/team-alerts.ts'
