/**
 * Botoes de resposta e listas — NR-420.
 *
 * O Buddy ainda nao manda nenhum dos dois. O Fake os aceita com os limites da
 * Meta, para o chat local mostra-los no dia em que ele mandar.
 *
 * Campos e limites conferidos em 22/12/2026:
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/interactive-reply-buttons-messages
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/interactive-list-messages
 */

export type InteractiveOption = {
  readonly id: string
  readonly title: string
  readonly description?: string
}

export type InteractiveContent = {
  /** O tipo da resposta que o toque gera. */
  readonly replyType: 'button_reply' | 'list_reply'
  readonly options: readonly InteractiveOption[]
}

const MAX_BUTTONS = 3
const MAX_BUTTON_TITLE = 20
const MAX_BUTTON_ID = 256
const MAX_BUTTON_BODY = 1024
const MAX_ROWS = 10
const MAX_ROW_TITLE = 24
const MAX_ROW_ID = 200
const MAX_ROW_DESCRIPTION = 72
const MAX_LIST_BODY = 4096

/** `undefined` quando a Meta recusaria o conteudo. */
export function readInteractive(
  value: unknown,
): { readonly text: string; readonly content: InteractiveContent } | undefined {
  const interactive = objectIn(value)
  const action = objectIn(interactive['action'])
  const text = objectIn(interactive['body'])['text']

  if (interactive['type'] === 'button') {
    const options = listIn(action['buttons']).map((button) => {
      const { id, title } = objectIn(button['reply'])
      return button['type'] === 'reply' ? { id, title } : {}
    })
    const isValid =
      isText(text, MAX_BUTTON_BODY) &&
      options.length >= 1 &&
      options.length <= MAX_BUTTONS &&
      new Set(options.map(({ title }) => title)).size === options.length &&
      options.every((o) => isText(o.id, MAX_BUTTON_ID) && isText(o.title, MAX_BUTTON_TITLE))
    return isValid
      ? { text, content: { replyType: 'button_reply', options: options as InteractiveOption[] } }
      : undefined
  }

  if (interactive['type'] === 'list') {
    const options = listIn(action['sections'])
      .flatMap((section) => listIn(section['rows']))
      .map(({ id, title, description }) => ({
        id,
        title,
        ...(description === undefined ? {} : { description }),
      }))
    const isValid =
      isText(text, MAX_LIST_BODY) &&
      isText(action['button'], MAX_BUTTON_TITLE) &&
      options.length >= 1 &&
      options.length <= MAX_ROWS &&
      options.every(
        (o) =>
          isText(o.id, MAX_ROW_ID) &&
          isText(o.title, MAX_ROW_TITLE) &&
          (o.description === undefined || isText(o.description, MAX_ROW_DESCRIPTION)),
      )
    return isValid
      ? { text, content: { replyType: 'list_reply', options: options as InteractiveOption[] } }
      : undefined
  }

  return undefined
}

function isText(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' && value !== '' && value.length <= maxLength
}

function objectIn(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
}

function listIn(value: unknown): readonly Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(objectIn) : []
}
