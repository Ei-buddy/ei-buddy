import { createHash, createHmac, randomUUID } from 'node:crypto'

/**
 * O que a Meta manda ao webhook — NR-418.
 *
 * Campos conferidos em 22/12/2026 na referencia oficial:
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/text
 */

export type BusinessNumber = {
  readonly phoneNumberId: string
  readonly displayPhoneNumber: string
}

export type InboundText = {
  /** Numero de quem escreve, com o pais: `5541988887777`. */
  readonly from: string
  readonly text: string
  /** Repetir o id e o que a Meta faz ao reentregar. */
  readonly id?: string
  readonly sentAt?: Date
  readonly profileName?: string
}

/** O toque dela em um botao, ou em um item de lista, de uma mensagem nossa. */
export type InteractiveReply = Omit<InboundText, 'text'> & {
  readonly reply: {
    readonly type: 'button_reply' | 'list_reply'
    readonly id: string
    readonly title: string
  }
  /** O id da mensagem que tinha o botao. */
  readonly inReplyTo: string
}

/** Recibo de uma mensagem NOSSA: chega no mesmo endereco das mensagens. */
export type StatusUpdate = {
  readonly messageId: string
  readonly to: string
  readonly status: 'sent' | 'delivered' | 'read' | 'failed'
  /** So em `failed`: o codigo da Meta, como `131047`. */
  readonly errorCode?: number
}

export type BatchItem = InboundText | InteractiveReply | StatusUpdate

/** Em que nivel do corpo a Meta juntou os avisos. */
export type BatchGrouping = 'messages' | 'changes' | 'entry'

export type WebhookPayload = ReturnType<typeof batchPayload>

const BUSINESS_ACCOUNT_ID = '100000000000001'

export function newMessageId(): string {
  return `wamid.${Buffer.from(randomUUID()).toString('base64')}`
}

export function textMessagePayload(business: BusinessNumber, message: InboundText): WebhookPayload {
  return batchPayload(business, [message])
}

export function statusPayload(business: BusinessNumber, update: StatusUpdate): WebhookPayload {
  return batchPayload(business, [update])
}

/** Varios avisos em uma entrega so. */
export function batchPayload(
  business: BusinessNumber,
  items: readonly BatchItem[],
  groupedBy: BatchGrouping = 'messages',
) {
  const contents = items.map((item) => itemContent(business, item))
  const values = groupedBy === 'messages' ? [mergeContents(contents)] : contents
  const changes = values.map((content) => ({
    field: 'messages',
    value: {
      messaging_product: 'whatsapp',
      metadata: {
        display_phone_number: business.displayPhoneNumber,
        phone_number_id: business.phoneNumberId,
      },
      ...content,
    },
  }))
  const groups = groupedBy === 'entry' ? changes.map((change) => [change]) : [changes]

  return {
    object: 'whatsapp_business_account',
    entry: groups.map((group) => ({ id: BUSINESS_ACCOUNT_ID, changes: group })),
  }
}

type ItemContent = ReturnType<typeof messageContent> | ReturnType<typeof statusContent>

function itemContent(business: BusinessNumber, item: BatchItem): ItemContent {
  return 'status' in item ? statusContent(item) : messageContent(business, item)
}

function mergeContents(contents: readonly ItemContent[]) {
  const texts = contents.filter((content) => 'messages' in content)
  const receipts = contents.filter((content) => 'statuses' in content)
  return {
    ...(texts.length === 0
      ? {}
      : {
          contacts: texts.flatMap((content) => content.contacts),
          messages: texts.flatMap((content) => content.messages),
        }),
    ...(receipts.length === 0 ? {} : { statuses: receipts.flatMap((content) => content.statuses) }),
  }
}

function messageContent(business: BusinessNumber, message: InboundText | InteractiveReply) {
  const userId = businessScopedUserId(message.from)
  return {
    contacts: [
      {
        profile: { name: message.profileName ?? 'Lojista de Teste' },
        wa_id: message.from,
        user_id: userId,
      },
    ],
    messages: [
      {
        from: message.from,
        from_user_id: userId,
        id: message.id ?? newMessageId(),
        timestamp: inSeconds(message.sentAt ?? new Date()),
        ...('reply' in message ? replyBody(business, message) : textBody(message)),
      },
    ],
  }
}

function textBody({ text }: InboundText) {
  return { type: 'text', text: { body: text } }
}

function replyBody(
  { displayPhoneNumber }: BusinessNumber,
  { reply: { type, id, title }, inReplyTo }: InteractiveReply,
) {
  return {
    context: { from: displayPhoneNumber, id: inReplyTo },
    type: 'interactive',
    interactive: { type, [type]: { id, title } },
  }
}

function statusContent({ messageId, to, status, errorCode }: StatusUpdate) {
  return {
    statuses: [
      {
        id: messageId,
        status,
        timestamp: inSeconds(new Date()),
        recipient_id: to,
        ...(errorCode === undefined
          ? {}
          : { errors: [{ code: errorCode, title: 'Message failed to send' }] }),
      },
    ],
  }
}

/** Segundos, e em texto: e assim que a Meta manda. */
function inSeconds(date: Date): string {
  return String(Math.floor(date.getTime() / 1000))
}

/**
 * Os bytes que saem para o webhook. A Meta escapa o que nao e ASCII e assina o
 * texto ja escapado; quem reserializa antes de conferir calcula outro HMAC, e o
 * Fake precisa pegar esse erro.
 */
export function serializePayload(payload: unknown): string {
  return JSON.stringify(payload).replace(
    /[\u0080-\uffff]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )
}

/** O valor de `X-Hub-Signature-256`. */
export function signBody(body: string, appSecret: string): string {
  return `sha256=${createHmac('sha256', appSecret).update(body, 'utf8').digest('hex')}`
}

/** Identificador que a Meta manda junto do numero; aqui, estavel por numero. */
function businessScopedUserId(phone: string): string {
  return `BR.${createHash('sha256').update(phone).digest('hex').slice(0, 20)}`
}
