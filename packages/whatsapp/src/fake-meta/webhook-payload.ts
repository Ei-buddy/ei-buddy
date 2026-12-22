import { createHash, createHmac, randomUUID } from 'node:crypto'

/**
 * O que a Meta manda ao webhook — NR-318.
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

export type TextMessagePayload = ReturnType<typeof textMessagePayload>

const BUSINESS_ACCOUNT_ID = '100000000000001'

export function newMessageId(): string {
  return `wamid.${Buffer.from(randomUUID()).toString('base64')}`
}

export function textMessagePayload(business: BusinessNumber, message: InboundText) {
  const userId = businessScopedUserId(message.from)
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: BUSINESS_ACCOUNT_ID,
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                display_phone_number: business.displayPhoneNumber,
                phone_number_id: business.phoneNumberId,
              },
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
                  /* Segundos, e em texto: e assim que a Meta manda. */
                  timestamp: String(Math.floor((message.sentAt ?? new Date()).getTime() / 1000)),
                  type: 'text',
                  text: { body: message.text },
                },
              ],
            },
          },
        ],
      },
    ],
  }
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
