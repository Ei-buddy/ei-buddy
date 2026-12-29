import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createDeliveryRules } from './delivery-rules.js'
import { handleGraphRequest } from './graph-api.js'
import type { GraphReply, InterceptSend, PresenceSignal, SentMessage } from './graph-api.js'
import {
  batchPayload,
  newMessageId,
  serializePayload,
  signBody,
  type BatchGrouping,
  type BatchItem,
  type InboundText,
} from './webhook-payload.js'

/**
 * Fake WhatsApp — NR-418, spec 015 FR-001.
 *
 * Um servidor HTTP no lugar da Meta, nos dois sentidos: recebe o que o NOSSO
 * adapter envia e entrega ao NOSSO webhook a mensagem assinada. Nada do nosso
 * lado e trocado; basta `WHATSAPP_API_BASE_URL` apontar para `url`.
 *
 * Diferente do `FakeMessageSender`, que substitui o adapter e serve a teste de
 * unidade. So escuta em 127.0.0.1 e nao entra em imagem de deploy.
 */

export type FakeMetaOptions = {
  readonly phoneNumberId: string
  readonly apiToken: string
  readonly appSecret: string
  readonly displayPhoneNumber?: string
  /** Ausente: porta livre qualquer. */
  readonly port?: number
  readonly interceptSend?: InterceptSend
}

export type WebhookDelivery = {
  readonly status: number
  readonly body: string
}

export type TextDelivery = WebhookDelivery & { readonly messageId: string }

export type BatchDelivery = WebhookDelivery & {
  /** Os ids das mensagens, na ordem; recibo nao entra. */
  readonly messageIds: readonly string[]
}

export type DeliverOptions = {
  /** Assina com outro segredo, como faria quem forja a mensagem. */
  readonly appSecret?: string
}

export type BatchOptions = DeliverOptions & { readonly groupedBy?: BatchGrouping }

export type FakeMeta = {
  /** O valor de `WHATSAPP_API_BASE_URL`. */
  readonly url: string
  /** Tudo o que saiu para o WhatsApp, na ordem. */
  readonly sent: readonly SentMessage[]
  readonly presence: readonly PresenceSignal[]
  /**
   * Cadastra o webhook como o painel da Meta: faz o handshake `GET` e recusa o
   * endereco que nao devolver o desafio.
   */
  connectWebhook(webhookUrl: string, verifyToken: string): Promise<void>
  /** Escreve como a lojista. Resolve quando o webhook responde. */
  sendText(message: InboundText, options?: DeliverOptions): Promise<TextDelivery>
  /** Varias mensagens, ou mensagens e recibos, em uma entrega so. */
  sendBatch(items: readonly BatchItem[], options?: BatchOptions): Promise<BatchDelivery>
  /** Entrega de novo o mesmo corpo, como a Meta faz quando nao recebe 200. */
  redeliver(messageId: string): Promise<WebhookDelivery>
  /** Entrega um corpo qualquer, assinado: recibo, midia, formato estranho. */
  deliver(payload: unknown, options?: DeliverOptions): Promise<WebhookDelivery>
  /**
   * O numero escreveu agora, sem passar pelo webhook. Fora da janela de 24 horas
   * o Fake recusa texto livre, e numero que nunca escreveu esta fora dela.
   */
  openServiceWindow(phone: string): void
  /** Adianta o relogio da janela de 24 horas. */
  advanceTime(ms: number): void
  removeFromWhatsApp(phone: string): void
  /** Desfaz `removeFromWhatsApp`. */
  returnToWhatsApp(phone: string): void
  /** Quantas mensagens ainda saem antes do limite; `undefined` tira o limite. */
  limitSends(remaining: number | undefined): void
  /** Para de atender, e quem envia ve conexao recusada. O estado continua. */
  goDown(): Promise<void>
  /** Volta no mesmo endereco. */
  comeBack(): Promise<void>
  /**
   * Espera ate `count` mensagens terem saido para o numero, contando desde o
   * inicio, e devolve todas.
   */
  waitForMessages(to: string, count: number, timeoutMs?: number): Promise<readonly SentMessage[]>
  /** Avisa a cada mensagem que sai. Devolve a funcao que cancela. */
  onSent(listener: (message: SentMessage) => void): () => void
  /** Avisa a cada envio bem formado que foi recusado. Devolve a funcao que cancela. */
  onRefused(listener: RefusalListener): () => void
  stop(): Promise<void>
}

export type RefusalListener = (message: SentMessage, refusal: GraphReply) => void

const DEFAULT_WAIT_MS = 15_000
/* O nosso webhook so responde depois do turno inteiro, modelo incluido. */
const WEBHOOK_TIMEOUT_MS = 120_000

export async function startFakeMeta(options: FakeMetaOptions): Promise<FakeMeta> {
  const sent: SentMessage[] = []
  const presence: PresenceSignal[] = []
  const rules = createDeliveryRules()
  /* Por id de mensagem recebida, o corpo em que ela veio. */
  const inboundPayloads = new Map<string, unknown>()
  const listeners = new Set<(message: SentMessage) => void>()
  const refusalListeners = new Set<RefusalListener>()
  let webhookUrl: string | undefined

  const business = {
    phoneNumberId: options.phoneNumberId,
    displayPhoneNumber: options.displayPhoneNumber ?? '554130000000',
  }

  const server = createServer((request, response) => {
    void (async () => {
      const reply = await handleGraphRequest(
        {
          phoneNumberId: options.phoneNumberId,
          apiToken: options.apiToken,
          interceptSend: async (message) => {
            const refusal = (await options.interceptSend?.(message)) ?? rules.refusalFor(message)
            if (refusal === undefined) return undefined
            for (const listener of refusalListeners) listener(message, refusal)
            return refusal
          },
          isKnownInbound: (id) => inboundPayloads.has(id),
          onPresence: (signal) => presence.push(signal),
          onSent: (message) => {
            sent.push(message)
            for (const listener of listeners) listener(message)
          },
        },
        {
          method: request.method ?? '',
          url: request.url ?? '/',
          authorization: request.headers.authorization,
          body: await readBody(request),
        },
      )
      response.writeHead(reply.status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(reply.body))
    })().catch((error: unknown) => {
      response.destroy(error instanceof Error ? error : new Error(String(error)))
    })
  })

  const listen = (port: number) =>
    new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '127.0.0.1', () => {
        server.off('error', reject)
        resolve()
      })
    })
  const close = () =>
    new Promise<void>((resolve, reject) => {
      if (!server.listening) return resolve()
      server.close((error) => (error === undefined ? resolve() : reject(error)))
      /* O `fetch` do adapter mantem a conexao aberta, e `close` a esperaria. */
      server.closeAllConnections()
    })

  await listen(options.port ?? 0)
  const { port } = server.address() as AddressInfo

  async function deliver(
    payload: unknown,
    { appSecret = options.appSecret }: DeliverOptions = {},
  ): Promise<WebhookDelivery> {
    if (webhookUrl === undefined) throw new Error('Chame connectWebhook antes de entregar.')
    /* Mensagem forjada nao passou pela Meta: nao abre janela nem existe para ela. */
    if (appSecret === options.appSecret) rememberInbound(payload)

    const body = serializePayload(payload)
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': signBody(body, appSecret),
      },
      body,
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
    })
    return { status: response.status, body: await response.text() }
  }

  function rememberInbound(payload: unknown): void {
    for (const { id, from, sentAt } of readMessages(payload)) {
      const isRedelivery = inboundPayloads.has(id)
      inboundPayloads.set(id, payload)
      /* Reentrega nao e mensagem nova: a janela conta de quando ela escreveu. */
      if (from !== undefined && !isRedelivery) rules.recordInbound(from, sentAt)
    }
  }

  async function sendBatch(
    items: readonly BatchItem[],
    { groupedBy, ...deliverOptions }: BatchOptions = {},
  ): Promise<BatchDelivery> {
    const identified = items.map((item) =>
      'status' in item ? item : { ...item, id: item.id ?? newMessageId() },
    )
    const messageIds = identified.flatMap((item) => ('status' in item ? [] : [item.id]))
    const payload = batchPayload(business, identified, groupedBy)
    return { messageIds, ...(await deliver(payload, deliverOptions)) }
  }

  const messagesTo = (to: string) => sent.filter((message) => message.to === to)

  function onSent(listener: (message: SentMessage) => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }

  return {
    url: `http://127.0.0.1:${port}`,
    sent,
    presence,
    deliver,
    sendBatch,
    onSent,
    onRefused: (listener) => {
      refusalListeners.add(listener)
      return () => refusalListeners.delete(listener)
    },
    openServiceWindow: (phone) => rules.recordInbound(phone, new Date()),
    advanceTime: rules.advanceTime,
    removeFromWhatsApp: rules.removeFromWhatsApp,
    returnToWhatsApp: rules.returnToWhatsApp,
    limitSends: rules.limitSends,
    goDown: close,
    comeBack: () => listen(port),

    connectWebhook: async (url, verifyToken) => {
      const challenge = String(Date.now())
      const handshake = new URL(url)
      handshake.searchParams.set('hub.mode', 'subscribe')
      handshake.searchParams.set('hub.challenge', challenge)
      handshake.searchParams.set('hub.verify_token', verifyToken)

      const response = await fetch(handshake, { signal: AbortSignal.timeout(DEFAULT_WAIT_MS) })
      if (!response.ok || (await response.text()) !== challenge) {
        throw new Error(`O webhook nao confirmou o desafio (HTTP ${response.status}).`)
      }
      webhookUrl = url
    },

    sendText: async (message, deliverOptions) => {
      const messageId = message.id ?? newMessageId()
      const { status, body } = await sendBatch([{ ...message, id: messageId }], deliverOptions)
      return { messageId, status, body }
    },

    redeliver: async (messageId) => {
      const payload = inboundPayloads.get(messageId)
      if (payload === undefined) throw new Error(`O Fake nunca entregou a mensagem ${messageId}.`)
      return deliver(payload)
    },

    waitForMessages: (to, count, timeoutMs = DEFAULT_WAIT_MS) =>
      new Promise((resolve, reject) => {
        const finishWhenReady = (): boolean => {
          const messages = messagesTo(to)
          if (messages.length < count) return false
          resolve(messages)
          return true
        }
        if (finishWhenReady()) return

        const timer = setTimeout(() => {
          stopListening()
          reject(new Error(`Esperava ${count} mensagem(ns) e saiu ${messagesTo(to).length}.`))
        }, timeoutMs)
        const stopListening = onSent(() => {
          if (!finishWhenReady()) return
          clearTimeout(timer)
          stopListening()
        })
      }),

    stop: close,
  }
}

type DeliveredMessage = {
  readonly id: string
  /** Ausente em quem usa nome de usuario. */
  readonly from: string | undefined
  readonly sentAt: Date
}

/** As mensagens de um corpo qualquer, inclusive o que o teste montou a mao. */
function readMessages(payload: unknown): readonly DeliveredMessage[] {
  return listIn(payload, 'entry')
    .flatMap((entry) => listIn(entry, 'changes'))
    .flatMap((change) => listIn(fieldOf(change, 'value'), 'messages'))
    .flatMap((message) => {
      const id = fieldOf(message, 'id')
      const from = fieldOf(message, 'from')
      if (typeof id !== 'string') return []
      return [
        {
          id,
          from: typeof from === 'string' ? from : undefined,
          sentAt: new Date(Number(fieldOf(message, 'timestamp')) * 1000),
        },
      ]
    })
}

function fieldOf(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined
}

function listIn(value: unknown, key: string): readonly unknown[] {
  const list = fieldOf(value, key)
  return Array.isArray(list) ? list : []
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}
