import type { ErrorEvent, EventHint, Exception, StackFrame } from '@sentry/node'
import { causeChain, describeFailure, failureType } from './describe-failure.js'
import { allowedFrames, stackWithoutMessage } from './stack-frames.js'

/**
 * A LISTA DO QUE PODE SAIR para o Sentry — FR-003, RNF-034.
 *
 * O evento e remontado do zero, campo a campo. O que o SDK, uma integracao ou
 * uma versao nova dele acrescentar (requisicao, cabecalho, breadcrumb, nome da
 * maquina, variavel local) nao esta aqui, entao nao sai. A versao 11 do SDK
 * passou a coletar tudo isso por padrao: lista do que esconder envelhece assim.
 *
 * Campo novo entra AQUI, com um formato que ele precisa obedecer.
 */

export const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const HTTP_METHOD = /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/
/** Rota modelo. Sem `%`, `?` ou tres digitos seguidos: isso ja seria a URL pedida. */
const ROUTE = /^(?!.*\d{3})\/[\w\-/:*.]{0,150}$/
const QUEUE = /^[a-z]+(-[a-z]+)*$/
const TOOL = /^[a-z]+(_[a-z]+)*$/
const SMALL_NUMBER = /^\d{1,3}$/

const ALLOWED_TAGS: Readonly<Record<string, RegExp>> = {
  service: /^(api|worker|web|mobile)$/,
  route: ROUTE,
  method: HTTP_METHOD,
  queue: QUEUE,
  tool: TOOL,
  attempt: SMALL_NUMBER,
  maxAttempts: SMALL_NUMBER,
  jobRef: UUID,
  requestId: UUID,
  companyId: UUID,
}

const EVENT_ID = /^[0-9a-f]{32}$/
export const RELEASE = /^[\w.@+-]{1,80}$/
const ENVIRONMENT = /^(development|test|dev|staging|production)$/

function matching(value: unknown, format: RegExp): string | undefined {
  return typeof value === 'string' && format.test(value) ? value : undefined
}

/** O Discord usa a mesma lista: o que nao pode ir ao Sentry nao vai a lugar nenhum. */
export function allowedTags(tags: ErrorEvent['tags']): Record<string, string> {
  return Object.fromEntries(
    Object.entries(ALLOWED_TAGS).flatMap(([key, format]) => {
      const value = tags?.[key]
      const text = matching(typeof value === 'number' ? String(value) : value, format)
      return text === undefined ? [] : [[key, text]]
    }),
  )
}

export type ParseStack = (stack: string) => StackFrame[]

function allowedException(error: unknown, parseStack: ParseStack, isHandled: boolean): Exception {
  const frames = allowedFrames(parseStack(stackWithoutMessage(error)))
  return {
    type: failureType(error),
    value: describeFailure(error),
    mechanism: { type: 'generic', handled: isHandled },
    ...(frames.length === 0 ? {} : { stacktrace: { frames } }),
  }
}

/** Onde aconteceu, para o titulo do erro no Sentry: `POST /sales`, a fila ou a ferramenta. */
export function transactionOf(tags: Record<string, string>): string | undefined {
  if (tags.tool !== undefined) return tags.tool
  if (tags.route !== undefined) return [tags.method, tags.route].filter(Boolean).join(' ')
  return tags.queue
}

function buildAllowedEvent(
  event: ErrorEvent,
  originalError: unknown,
  parseStack: ParseStack,
): ErrorEvent {
  const tags = allowedTags(event.tags)
  const transaction = transactionOf(tags)
  const eventId = matching(event.event_id, EVENT_ID)
  const release = matching(event.release, RELEASE)
  const environment = matching(event.environment, ENVIRONMENT)
  const userId = matching(event.user?.id, UUID)
  const level = event.level === 'fatal' ? 'fatal' : 'error'

  return {
    type: undefined,
    ...(eventId === undefined ? {} : { event_id: eventId }),
    ...(typeof event.timestamp === 'number' ? { timestamp: event.timestamp } : {}),
    ...(event.platform === 'node' || event.platform === 'javascript'
      ? { platform: event.platform }
      : {}),
    level,
    ...(release === undefined ? {} : { release }),
    ...(environment === undefined ? {} : { environment }),
    ...(transaction === undefined ? {} : { transaction }),
    ...(userId === undefined ? {} : { user: { id: userId } }),
    tags,
    exception: {
      /* O Sentry le da causa mais funda para o erro lancado. */
      values: causeChain(originalError)
        .map((error) => allowedException(error, parseStack, level !== 'fatal'))
        .reverse(),
    },
  }
}

/**
 * O `beforeSend` de todo SDK do Sentry daqui.
 *
 * Precisa do erro ORIGINAL (`hint.originalException`): do evento pronto so da
 * para ler a mensagem crua, que nao sai. E nunca lanca: quando um `beforeSend`
 * lanca, o SDK manda o erro DELE sem passar por aqui de novo.
 */
export function createBeforeSend(
  parseStack: ParseStack,
): (event: ErrorEvent, hint: EventHint) => ErrorEvent | null {
  return (event, hint) => {
    try {
      return buildAllowedEvent(event, hint.originalException, parseStack)
    } catch {
      /* Sem certeza do que sairia, nao sai. O erro ja esta no log. */
      return null
    }
  }
}
