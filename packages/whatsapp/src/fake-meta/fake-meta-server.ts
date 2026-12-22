import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { handleGraphRequest } from './graph-api.js'
import type { InterceptSend, PresenceSignal, SentMessage } from './graph-api.js'
import {
  newMessageId,
  serializePayload,
  signBody,
  textMessagePayload,
  type InboundText,
} from './webhook-payload.js'

/**
 * Fake WhatsApp — NR-318, spec 015 FR-001.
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

export type DeliverOptions = {
  /** Assina com outro segredo, como faria quem forja a mensagem. */
  readonly appSecret?: string
}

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
  /** Entrega um corpo qualquer, assinado: recibo, midia, lote. */
  deliver(payload: unknown, options?: DeliverOptions): Promise<WebhookDelivery>
  /**
   * Espera ate `count` mensagens terem saido para o numero, contando desde o
   * inicio, e devolve todas.
   */
  waitForMessages(to: string, count: number, timeoutMs?: number): Promise<readonly SentMessage[]>
  /** Avisa a cada mensagem que sai. Devolve a funcao que cancela. */
  onSent(listener: (message: SentMessage) => void): () => void
  stop(): Promise<void>
}

const DEFAULT_WAIT_MS = 15_000
/* O nosso webhook so responde depois do turno inteiro, modelo incluido. */
const WEBHOOK_TIMEOUT_MS = 120_000

export async function startFakeMeta(options: FakeMetaOptions): Promise<FakeMeta> {
  const sent: SentMessage[] = []
  const presence: PresenceSignal[] = []
  const inboundIds = new Set<string>()
  const listeners = new Set<(message: SentMessage) => void>()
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
          interceptSend: options.interceptSend,
          isKnownInbound: (id) => inboundIds.has(id),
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

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.port ?? 0, '127.0.0.1', resolve)
  })
  const { port } = server.address() as AddressInfo

  async function deliver(
    payload: unknown,
    { appSecret = options.appSecret }: DeliverOptions = {},
  ): Promise<WebhookDelivery> {
    if (webhookUrl === undefined) throw new Error('Chame connectWebhook antes de entregar.')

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
    onSent,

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
      inboundIds.add(messageId)
      const payload = textMessagePayload(business, { ...message, id: messageId })
      return { messageId, ...(await deliver(payload, deliverOptions)) }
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

    stop: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error === undefined ? resolve() : reject(error)))
        /* O `fetch` do adapter mantem a conexao aberta, e `close` a esperaria. */
        server.closeAllConnections()
      }),
  }
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}
