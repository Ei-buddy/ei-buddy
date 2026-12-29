import { readInteractive, type InteractiveContent } from './interactive.js'
import { newMessageId } from './webhook-payload.js'

/**
 * A parte da Graph API que o nosso codigo chama — NR-418: enviar mensagem,
 * marcar lido, mostrar digitando e consultar o numero.
 *
 * Aqui fica a recusa por formato ou credencial. Janela de 24 horas, limite de
 * envio e numero sem WhatsApp estao em `delivery-rules.ts`.
 */

export type GraphReply = { readonly status: number; readonly body: unknown }

export type SentMessage = {
  readonly id: string
  readonly to: string
  readonly type: 'text' | 'image' | 'document' | 'interactive'
  /** Texto da mensagem; `null` em midia. */
  readonly text: string | null
  /** So em `interactive`: o que da para tocar. */
  readonly interactive?: InteractiveContent
  /** O corpo inteiro que o adapter mandou. */
  readonly raw: Readonly<Record<string, unknown>>
}

export type PresenceSignal = {
  readonly messageId: string
  readonly kind: 'read' | 'typing'
}

/**
 * Chamado com cada envio bem formado, antes de ele contar como enviado.
 * Devolver uma resposta recusa o envio com ela; `undefined` deixa passar.
 */
export type InterceptSend = (
  message: SentMessage,
) => GraphReply | undefined | Promise<GraphReply | undefined>

export type GraphRequest = {
  readonly method: string
  /** Caminho com a consulta: `/v25.0/123/messages`. */
  readonly url: string
  readonly authorization: string | undefined
  readonly body: string
}

export type GraphApiOptions = {
  readonly phoneNumberId: string
  readonly apiToken: string
  readonly isKnownInbound: (messageId: string) => boolean
  readonly onSent: (message: SentMessage) => void
  readonly onPresence: (signal: PresenceSignal) => void
  readonly interceptSend?: InterceptSend | undefined
}

const MAX_TEXT_LENGTH = 4096

/** O envelope de erro da Meta, para o `interceptSend` responder igual a ela. */
export function graphError(
  status: number,
  code: number,
  title: string,
  details = title,
): GraphReply {
  return {
    status,
    body: {
      error: {
        message: `(#${code}) ${title}`,
        type: 'OAuthException',
        code,
        error_data: { messaging_product: 'whatsapp', details },
        fbtrace_id: 'FakeMetaTrace',
      },
    },
  }
}

const invalidParameter = (details: string): GraphReply =>
  graphError(400, 100, 'Invalid parameter', details)

export async function handleGraphRequest(
  options: GraphApiOptions,
  request: GraphRequest,
): Promise<GraphReply> {
  if (request.authorization !== `Bearer ${options.apiToken}`) {
    return graphError(401, 190, 'Invalid OAuth access token')
  }

  const { pathname } = new URL(request.url, 'http://localhost')
  const [version, phoneNumberId, resource, ...rest] = pathname.slice(1).split('/')
  const isKnownNumber = /^v\d+\.\d+$/.test(version ?? '') && phoneNumberId === options.phoneNumberId
  if (!isKnownNumber || rest.length > 0) return invalidParameter('Object does not exist')

  if (request.method === 'GET' && resource === undefined) {
    return { status: 200, body: { quality_rating: 'GREEN', id: options.phoneNumberId } }
  }
  if (request.method !== 'POST' || resource !== 'messages') {
    return invalidParameter('Unsupported request')
  }

  const body = parseObject(request.body)
  if (body === undefined) return invalidParameter('Body is not a JSON object')
  if (body['messaging_product'] !== 'whatsapp') {
    return invalidParameter('messaging_product is required')
  }

  return body['status'] === 'read' ? markAsRead(options, body) : send(options, body)
}

function markAsRead(options: GraphApiOptions, body: Record<string, unknown>): GraphReply {
  const messageId = body['message_id']
  if (typeof messageId !== 'string' || !options.isKnownInbound(messageId)) {
    return graphError(400, 131009, 'Parameter value is not valid', 'Unknown message_id')
  }

  const indicator = body['typing_indicator']
  if (indicator !== undefined && asObject(indicator)?.['type'] !== 'text') {
    return invalidParameter('typing_indicator.type must be text')
  }

  options.onPresence({ messageId, kind: indicator === undefined ? 'read' : 'typing' })
  return { status: 200, body: { success: true } }
}

async function send(options: GraphApiOptions, body: Record<string, unknown>): Promise<GraphReply> {
  const to = body['to']
  /* A Meta tambem aceita numero sem pais, e entrega no lugar errado. O Fake
     recusa: aqui isso so pode ser defeito nosso. */
  if (typeof to !== 'string' || !/^\d{12,15}$/.test(to)) {
    return invalidParameter('to must have the country code and only digits')
  }

  const content = readContent(body)
  if (content === undefined) return invalidParameter('Invalid message content')

  const message: SentMessage = { id: newMessageId(), to, ...content, raw: body }
  const refusal = await options.interceptSend?.(message)
  if (refusal !== undefined) return refusal

  options.onSent(message)
  return {
    status: 200,
    body: {
      messaging_product: 'whatsapp',
      contacts: [{ input: to, wa_id: to }],
      messages: [{ id: message.id }],
    },
  }
}

function readContent(
  body: Record<string, unknown>,
): Pick<SentMessage, 'type' | 'text' | 'interactive'> | undefined {
  const { type } = body
  if (type === 'interactive') {
    const interactive = readInteractive(body['interactive'])
    return interactive && { type, text: interactive.text, interactive: interactive.content }
  }
  if (type === 'text') {
    const text = asObject(body['text'])?.['body']
    const isValid = typeof text === 'string' && text !== '' && text.length <= MAX_TEXT_LENGTH
    return isValid ? { type, text } : undefined
  }
  if (type === 'image' || type === 'document') {
    const link = asObject(body[type])?.['link']
    return typeof link === 'string' && URL.canParse(link) ? { type, text: null } : undefined
  }
  return undefined
}

function parseObject(text: string): Record<string, unknown> | undefined {
  try {
    return asObject(JSON.parse(text))
  } catch {
    return undefined
  }
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}
