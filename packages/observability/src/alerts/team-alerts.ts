import { transactionOf } from '../allowed-event.js'
import type { ErrorContext, ErrorReporter } from '../error-reporter.js'
import {
  errorAlertText,
  highErrorRateText,
  stormText,
  type ErrorAlert,
  type MessageOrigin,
} from './alert-message.js'
import { createAlertThrottle, type AlertStore } from './alert-throttle.js'
import { criticalOperationOf } from './critical-operations.js'
import { createDiscordChannel, discordOffReason, type TeamChannel } from './discord-channel.js'
import { fingerprintOf, identifyError } from './error-identity.js'

/**
 * Os alertas imediatos do time — spec 014, NR-305.
 *
 * Saem daqui, e nao de uma regra no Sentry: continuam valendo com o Sentry fora
 * do ar ou sem conta, e o que alerta fica no codigo, com teste. O Sentry guarda e
 * agrupa; NAO se cria regra la para o Discord, ou o mesmo erro avisaria duas vezes.
 *
 * Sistema fora do ar, worker parado e fila atrasada sao do vigia externo
 * (`scripts/vigia.mjs`): quem caiu nao avisa que caiu.
 */

const HOUR_MS = 60 * 60_000
const DAY_MS = 24 * HOUR_MS

/** O erro comum avisa quando e NOVO: esquecido depois do prazo da FR-036. */
const NEW_ERROR_PERIOD_MS = 90 * DAY_MS

const STORM_WINDOW_MS = 10 * 60_000
/** O canal aceita uns 30 por minuto. Os criticos tem cota propria: ruido nao os cala. */
const STORM_LIMIT = { urgent: 20, 'new-error': 10 } as const

type Log = (level: 'info' | 'warn', message: string, fields: Record<string, string>) => void

export type TeamAlertsConfig = Omit<MessageOrigin, 'webUrl' | 'sentryOrgSlug'> & {
  readonly webhookUrl: string | undefined
  readonly webUrl?: string | undefined
  readonly sentryOrgSlug?: string | undefined
  readonly store?: AlertStore | undefined
  readonly log: Log
  /** So para teste. */
  readonly channel?: TeamChannel
  readonly now?: () => number
}

export type TeamAlerts = {
  readonly reporter: ErrorReporter
  /** Taxa de 5xx acima do limite — RNF-061. Chamar a cada erro nao repete o aviso. */
  highErrorRate(): void
  /** Por que nao esta avisando; ausente quando esta. */
  readonly offReason?: string
}

const isOrgSlug = (slug: string | undefined): slug is string =>
  slug !== undefined && /^[a-z0-9][a-z0-9-]{0,60}$/.test(slug)

export function createTeamAlerts(config: TeamAlertsConfig): TeamAlerts {
  const { webhookUrl, environment, log, now = Date.now } = config
  const offReason = discordOffReason(webhookUrl, environment)
  if (webhookUrl === undefined || offReason !== undefined) {
    return {
      reporter: { report: () => undefined, flush: async () => undefined },
      highErrorRate: () => undefined,
      offReason: offReason ?? 'DISCORD_ALERTS_WEBHOOK_URL ausente',
    }
  }

  const channel = config.channel ?? createDiscordChannel({ webhookUrl })
  const throttle = createAlertThrottle(config.store, now)
  const origin: MessageOrigin = {
    service: config.service,
    environment,
    release: config.release,
    webUrl: config.webUrl?.replace(/\/+$/, ''),
    sentryOrgSlug: isOrgSlug(config.sentryOrgSlug) ? config.sentryOrgSlug : undefined,
  }
  const inFlight = new Set<Promise<void>>()
  const recent: Record<keyof typeof STORM_LIMIT, number[]> = { urgent: [], 'new-error': [] }

  function isStorm(kind: keyof typeof STORM_LIMIT): boolean {
    recent[kind] = recent[kind].filter((at) => at > now() - STORM_WINDOW_MS)
    if (recent[kind].length >= STORM_LIMIT[kind]) return true
    recent[kind].push(now())
    return false
  }

  async function deliver(key: string, periodMs: number, text: string): Promise<void> {
    const result = await channel.send(text)
    if (result.status === 'delivered') return throttle.confirm(key, periodMs)
    log('warn', 'alerta nao chegou ao Discord', { alert: key, reason: result.reason })
    await throttle.release(key)
  }

  async function raise(
    key: string,
    kind: keyof typeof STORM_LIMIT,
    periodMs: number,
    text: string,
  ): Promise<void> {
    if (!(await throttle.reserve(key))) return
    if (!isStorm(kind)) return deliver(key, periodMs, text)

    log('warn', 'alerta contido: muitos erros diferentes ao mesmo tempo', { alert: key })
    await throttle.release(key)
    const stormKey = `storm:${config.service}`
    if (await throttle.reserve(stormKey)) await deliver(stormKey, HOUR_MS, stormText(origin))
  }

  function track(work: Promise<void>): void {
    const settled = work
      .catch(() => log('warn', 'alerta nao foi montado', {}))
      .finally(() => inFlight.delete(settled))
    inFlight.add(settled)
  }

  function alertOf(context: ErrorContext): ErrorAlert | undefined {
    if (context.level === 'fatal') return { kind: 'crash' }
    const operation = criticalOperationOf(context)
    if (operation !== undefined) return { kind: 'critical', operation }
    return environment === 'production' ? { kind: 'new-error' } : undefined
  }

  async function raiseError(error: unknown, context: ErrorContext): Promise<void> {
    const alert = alertOf(context)
    if (alert === undefined) return
    const isNewError = alert.kind === 'new-error'
    const identity = identifyError(error)
    const scope = alert.kind === 'critical' ? alert.operation.area : alert.kind
    const { route, method, queue, tool } = context
    const place = transactionOf({
      ...(route === undefined ? {} : { route }),
      ...(method === undefined ? {} : { method }),
      ...(queue === undefined ? {} : { queue }),
      ...(tool === undefined ? {} : { tool }),
    })
    await raise(
      fingerprintOf(scope, identity, place ?? config.service),
      isNewError ? 'new-error' : 'urgent',
      isNewError ? NEW_ERROR_PERIOD_MS : HOUR_MS,
      errorAlertText(alert, identity, context, origin),
    )
  }

  return {
    reporter: {
      report: (error, context = {}) => track(raiseError(error, context)),
      flush: async (timeoutMs) => {
        let timer: NodeJS.Timeout | undefined
        const deadline = new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs)
        })
        await Promise.race([Promise.all(inFlight), deadline])
        clearTimeout(timer)
      },
    },
    highErrorRate: () => track(raise('error-rate', 'urgent', HOUR_MS, highErrorRateText(origin))),
  }
}
