import type { ErrorEvent, EventHint, Exception, StackFrame } from '@sentry/core'
import { causeChain, describeFailure, failureType, isOurDescription } from './describe-failure.ts'
import { allowedFrames, stackWithoutMessage } from './stack-frames.ts'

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
export const HTTP_METHOD = /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/
/** Rota modelo. Sem `%`, `?` ou tres digitos seguidos: isso ja seria a URL pedida. */
export const ROUTE = /^(?!.*\d{3})\/[\w\-/:*.]{0,150}$/
export const QUEUE = /^[a-z]+(-[a-z]+)*$/
const TOOL = /^[a-z]+(_[a-z]+)*$/
export const SMALL_NUMBER = /^\d{1,3}$/
/**
 * O codigo que o Next da ao erro do servidor. A tela recebe so ele, no lugar da
 * mensagem: e o que junta o erro visto no navegador ao que quebrou no servidor.
 */
const NEXT_DIGEST = /^\d{1,10}(@E\d{1,4})?$/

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
  digest: NEXT_DIGEST,
}

export const EVENT_ID = /^[0-9a-f]{32}$/
export const RELEASE = /^[\w.@+-]{1,80}$/
export const ENVIRONMENT = /^(development|test|dev|staging|production)$/

export function matching(value: unknown, format: RegExp): string | undefined {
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

const levelOf = (event: ErrorEvent): 'fatal' | 'error' =>
  event.level === 'fatal' ? 'fatal' : 'error'

function eventWith(event: ErrorEvent, exceptions: Exception[]): ErrorEvent {
  const tags = allowedTags(event.tags)
  const transaction = transactionOf(tags)
  const eventId = matching(event.event_id, EVENT_ID)
  const release = matching(event.release, RELEASE)
  const environment = matching(event.environment, ENVIRONMENT)
  const userId = matching(event.user?.id, UUID)

  return {
    type: undefined,
    ...(eventId === undefined ? {} : { event_id: eventId }),
    ...(typeof event.timestamp === 'number' ? { timestamp: event.timestamp } : {}),
    ...(event.platform === 'node' || event.platform === 'javascript'
      ? { platform: event.platform }
      : {}),
    level: levelOf(event),
    ...(release === undefined ? {} : { release }),
    ...(environment === undefined ? {} : { environment }),
    ...(transaction === undefined ? {} : { transaction }),
    ...(userId === undefined ? {} : { user: { id: userId } }),
    tags,
    exception: { values: exceptions },
  }
}

export function buildAllowedEvent(
  event: ErrorEvent,
  originalError: unknown,
  parseStack: ParseStack,
): ErrorEvent {
  const isHandled = levelOf(event) !== 'fatal'
  /* O Sentry le da causa mais funda para o erro lancado. */
  const exceptions = causeChain(originalError)
    .map((error) => allowedException(error, parseStack, isHandled))
    .reverse()
  return eventWith(event, exceptions)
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

const CLASS_NAME = /^[A-Za-z_$][\w$]{0,60}$/
const MAX_EXCEPTIONS = 5
const MAX_FRAMES = 50

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

function reviewException(input: unknown, isHandled: boolean): Exception | undefined {
  if (!isRecord(input)) return undefined
  const type = matching(input.type, CLASS_NAME)
  if (type === undefined || typeof input.value !== 'string') return undefined
  if (!isOurDescription(input.value)) return undefined

  const sent = isRecord(input.stacktrace) ? input.stacktrace.frames : undefined
  const frames = Array.isArray(sent)
    ? allowedFrames(sent.slice(-MAX_FRAMES).filter(isRecord) as StackFrame[])
    : []
  return {
    type,
    value: input.value,
    mechanism: { type: 'generic', handled: isHandled },
    ...(frames.length === 0 ? {} : { stacktrace: { frames } }),
  }
}

/**
 * A mesma lista, aplicada a um evento que veio de FORA — o do navegador e o do
 * app, que chegam por uma rota publica. Quem o montou passou pela lista, mas nada
 * obriga quem chama a rota a ter passado.
 *
 * `undefined` = nao e um evento nosso, e nao segue.
 */
export function reviewEvent(input: unknown): ErrorEvent | undefined {
  if (!isRecord(input)) return undefined
  const { tags, user, exception } = input
  if (!isRecord(tags) || !isRecord(exception) || !Array.isArray(exception.values)) return undefined

  const event = {
    ...input,
    tags,
    user: isRecord(user) ? user : {},
  } as unknown as ErrorEvent
  const isHandled = levelOf(event) !== 'fatal'
  const exceptions = exception.values
    .slice(-MAX_EXCEPTIONS)
    .map((sent) => reviewException(sent, isHandled))
    .filter((reviewed) => reviewed !== undefined)
  return exceptions.length === 0 ? undefined : eventWith(event, exceptions)
}
