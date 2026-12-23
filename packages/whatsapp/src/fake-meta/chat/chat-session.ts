import type { FakeMeta } from '../fake-meta-server.js'
import type { GraphReply, SentMessage } from '../graph-api.js'
import type { InteractiveOption } from '../interactive.js'
import { newMessageId, type BatchItem } from '../webhook-payload.js'

/**
 * A conversa do chat local, sem HTTP — NR-420.
 *
 * Só liga a tela aos controles que o Fake WhatsApp já tem, e guarda o que
 * mostrar. Vive em memória: reiniciar o comando começa uma conversa limpa na
 * tela, mas o Buddy continua lembrando dela pelo banco.
 */

export type ChatShop = {
  /** Com o país: `5541988887777`. */
  readonly phone: string
  readonly name: string
  readonly ownerName?: string
  /** Só da loja que o próprio chat criou. */
  readonly login?: { readonly email: string; readonly secret: string }
}

export type ShopDirectory = {
  /** As lojas de teste que o chat criou neste banco. */
  list(): Promise<readonly ChatShop[]>
  /** De quem é o número, pela mesma regra do webhook. */
  find(phone: string): Promise<ChatShop | undefined>
  create(): Promise<ChatShop>
}

export type ChatModel = {
  readonly kind: 'double' | 'real'
  readonly title: string
  readonly notice: string
  /** O que o modelo dublê entende; vazio no real. */
  readonly phrases: readonly { readonly example: string; readonly explanation: string }[]
  /** O gasto desde que o chat subiu, já em texto. Ausente no dublê. */
  readonly describeCost?: () => string
}

export type ChatEntry =
  | {
      readonly kind: 'owner'
      readonly id: string
      readonly text: string
      readonly at: string
      readonly delivery: 'sending' | 'delivered' | 'failed'
      readonly isRead: boolean
    }
  | {
      readonly kind: 'buddy'
      readonly id: string
      readonly text: string
      readonly at: string
      readonly options: readonly InteractiveOption[]
    }
  | { readonly kind: 'notice'; readonly id: string; readonly text: string; readonly at: string }

export type ChatState = {
  readonly model: Omit<ChatModel, 'describeCost'> & { readonly cost?: string }
  readonly shops: readonly ChatShop[]
  readonly meta: {
    readonly isDown: boolean
    readonly isLimited: boolean
    readonly isWindowClosed: boolean
  }
  readonly conversations: Readonly<
    Record<string, { readonly isOnWhatsApp: boolean; readonly entries: readonly ChatEntry[] }>
  >
}

/** O pedido não faz sentido agora; a mensagem é para quem está na tela. */
export class ChatRequestError extends Error {
  override readonly name = 'ChatRequestError'
}

type OwnerEntry = Extract<ChatEntry, { kind: 'owner' }>
type Conversation = { isOnWhatsApp: boolean; entries: ChatEntry[] }

/** Passa do limite de 24 horas com folga. */
const PAST_SERVICE_WINDOW_MS = 25 * 60 * 60 * 1000
const MINUTE_MS = 60_000

const REFUSAL_REASONS: Record<number, string> = {
  131026: 'o número não tem WhatsApp',
  131047: 'passaram 24 horas desde a última mensagem dela',
  130429: 'o limite de envio acabou',
}

export type ChatSession = ReturnType<typeof createChatSession>

export function createChatSession(options: {
  readonly fake: FakeMeta
  readonly shops: ShopDirectory
  readonly model: ChatModel
}) {
  const { fake, model } = options
  const conversations = new Map<string, Conversation>()
  const listeners = new Set<() => void>()
  let shops: readonly ChatShop[] = []
  let isDown = false
  let isLimited = false
  let isWindowClosed = false
  let refusals = 0
  /* Cair e voltar abrem e fecham a mesma porta: um pedido por vez. */
  let outage = Promise.resolve()

  const changed = () => {
    for (const listener of listeners) listener()
  }

  function conversationOf(phone: string): Conversation {
    const existing = conversations.get(phone)
    if (existing !== undefined) return existing
    const created: Conversation = { isOnWhatsApp: true, entries: [] }
    conversations.set(phone, created)
    return created
  }

  function add(phone: string, entry: ChatEntry): void {
    conversationOf(phone).entries.push(entry)
    changed()
  }

  function notify(phone: string, text: string): void {
    add(phone, { kind: 'notice', id: newMessageId(), text, at: new Date().toISOString() })
  }

  const stopListening = [
    fake.onSent((message) => {
      add(message.to, {
        kind: 'buddy',
        id: message.id,
        text: message.text ?? mediaLabel(message),
        at: new Date().toISOString(),
        options: message.interactive?.options ?? [],
      })
    }),
    fake.onRefused((message, refusal) => {
      refusals += 1
      notify(message.to, `O WhatsApp recusou a resposta: ${reasonOf(refusal)}.`)
    }),
  ]

  function setDelivery(phone: string, ids: readonly string[], delivery: OwnerEntry['delivery']) {
    const { entries } = conversationOf(phone)
    for (const [index, entry] of entries.entries()) {
      if (entry.kind === 'owner' && ids.includes(entry.id)) entries[index] = { ...entry, delivery }
    }
    changed()
  }

  /** O webhook só responde depois do turno: aqui já se sabe se saiu resposta. */
  async function deliver(
    phone: string,
    ids: readonly string[],
    action: () => Promise<{ readonly status: number }>,
  ): Promise<number> {
    const repliesBefore = fake.sent.length + refusals
    setDelivery(phone, ids, 'sending')
    try {
      const { status } = await action()
      const isAccepted = status === 200
      setDelivery(phone, ids, isAccepted ? 'delivered' : 'failed')
      if (!isAccepted) {
        notify(
          phone,
          `A api respondeu ${status}. A Meta entregaria de novo mais tarde: use "Entregar de novo".`,
        )
      }
      return isAccepted ? fake.sent.length + refusals - repliesBefore : 0
    } catch {
      setDelivery(phone, ids, 'failed')
      notify(phone, 'A api não respondeu. Veja o terminal do chat local.')
      return 0
    }
  }

  function write(phone: string, texts: readonly string[], sentAt: Date): readonly string[] {
    return texts.map((text) => {
      const id = newMessageId()
      add(phone, {
        kind: 'owner',
        id,
        text,
        at: sentAt.toISOString(),
        delivery: 'sending',
        isRead: false,
      })
      return id
    })
  }

  async function deliverNew(phone: string, items: readonly BatchItem[], ids: readonly string[]) {
    /* Mensagem dela reabre a janela, e o relógio do Fake volta ao de verdade. */
    restoreClock()
    const replies = await deliver(phone, ids, () => fake.sendBatch(items))
    const isAccepted = conversationOf(phone).entries.some(
      (entry) => entry.kind === 'owner' && ids.includes(entry.id) && entry.delivery === 'delivered',
    )
    if (isAccepted && replies === 0) notify(phone, 'A api aceitou, e o Buddy não respondeu.')
  }

  function restoreClock(): void {
    if (!isWindowClosed) return
    fake.advanceTime(-PAST_SERVICE_WINDOW_MS)
    isWindowClosed = false
    changed()
  }

  function setOutage(shouldBeDown: boolean): Promise<void> {
    outage = outage.then(async () => {
      if (isDown === shouldBeDown) return
      await (shouldBeDown ? fake.goDown() : fake.comeBack())
      isDown = shouldBeDown
      changed()
    })
    return outage
  }

  const isRead = (id: string) => fake.presence.some((signal) => signal.messageId === id)

  return {
    onChange: (listener: () => void): (() => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },

    loadShops: async (): Promise<void> => {
      shops = await options.shops.list()
      changed()
    },

    findShop: (phone: string) => options.shops.find(phone),

    createShop: async (): Promise<ChatShop> => {
      const shop = await options.shops.create()
      shops = await options.shops.list()
      changed()
      return shop
    },

    /** Resolve quando a api responde; a tela acompanha pelo estado. */
    send: async (phone: string, text: string, delayMinutes = 0): Promise<void> => {
      const sentAt = new Date(Date.now() - delayMinutes * MINUTE_MS)
      const ids = write(phone, [text], sentAt)
      await deliverNew(
        phone,
        ids.map((id) => ({ id, from: phone, text, sentAt })),
        ids,
      )
    },

    /** Várias mensagens em uma entrega só. */
    sendTogether: async (phone: string, texts: readonly string[]): Promise<void> => {
      const sentAt = new Date()
      const ids = write(phone, texts, sentAt)
      const items = ids.map((id, index) => ({ id, from: phone, text: texts[index] ?? '', sentAt }))
      await deliverNew(phone, items, ids)
    },

    /** Toca em um botão, ou em um item de lista, de uma resposta do Buddy. */
    choose: async (phone: string, messageId: string, optionId: string): Promise<void> => {
      const interactive = fake.sent.find(
        (message) => message.id === messageId && message.to === phone,
      )?.interactive
      const option = interactive?.options.find(({ id }) => id === optionId)
      if (interactive === undefined || option === undefined) {
        throw new ChatRequestError('Essa opção não existe mais nesta conversa.')
      }
      const ids = write(phone, [option.title], new Date())
      const reply = { type: interactive.replyType, id: option.id, title: option.title }
      await deliverNew(
        phone,
        ids.map((id) => ({ id, from: phone, reply, inReplyTo: messageId })),
        ids,
      )
    },

    redeliver: async (phone: string, messageId: string): Promise<void> => {
      const entry = conversationOf(phone).entries.find(({ id }) => id === messageId)
      if (entry?.kind !== 'owner') throw new ChatRequestError('Essa mensagem não é desta conversa.')
      const replies = await deliver(phone, [messageId], () => fake.redeliver(messageId))
      const outcome = replies === 0 ? 'nenhuma resposta nova' : `respostas novas: ${replies}`
      notify(phone, `"${shorten(entry.text)}" foi entregue de novo: ${outcome}.`)
    },

    setOutage,

    setLimited: (shouldLimit: boolean): void => {
      isLimited = shouldLimit
      fake.limitSends(shouldLimit ? 0 : undefined)
      changed()
    },

    setOnWhatsApp: (phone: string, isOnWhatsApp: boolean): void => {
      if (isOnWhatsApp) fake.returnToWhatsApp(phone)
      else fake.removeFromWhatsApp(phone)
      conversationOf(phone).isOnWhatsApp = isOnWhatsApp
      changed()
    },

    closeWindow: (): void => {
      if (isWindowClosed) return
      fake.advanceTime(PAST_SERVICE_WINDOW_MS)
      isWindowClosed = true
      changed()
    },

    openWindow: (phone: string): void => {
      restoreClock()
      fake.openServiceWindow(phone)
    },

    state: (): ChatState => {
      const { describeCost, ...shown } = model
      return {
        model: { ...shown, ...(describeCost === undefined ? {} : { cost: describeCost() }) },
        shops,
        meta: { isDown, isLimited, isWindowClosed },
        conversations: Object.fromEntries(
          [...conversations].map(([phone, { isOnWhatsApp, entries }]) => [
            phone,
            {
              isOnWhatsApp,
              entries: entries.map((entry) =>
                entry.kind === 'owner' ? { ...entry, isRead: isRead(entry.id) } : entry,
              ),
            },
          ]),
        ),
      }
    },

    close: (): void => {
      for (const stop of stopListening) stop()
      listeners.clear()
    },
  }
}

function mediaLabel({ type }: SentMessage): string {
  return type === 'image' ? '[imagem]' : '[documento]'
}

function reasonOf({ body }: GraphReply): string {
  const code = (body as { readonly error?: { readonly code?: number } } | undefined)?.error?.code
  return REFUSAL_REASONS[code ?? 0] ?? `código ${code ?? 'desconhecido'}`
}

function shorten(text: string): string {
  return text.length > 40 ? `${text.slice(0, 40)}…` : text
}
