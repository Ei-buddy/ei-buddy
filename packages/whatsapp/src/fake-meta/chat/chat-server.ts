import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { FakeMeta } from '../fake-meta-server.js'
import {
  ChatRequestError,
  createChatSession,
  type ChatModel,
  type ChatSession,
  type ShopDirectory,
} from './chat-session.js'

/**
 * A tela do chat local — NR-420, spec 015 FR-005.
 *
 * Só escuta em 127.0.0.1. Isso não basta: qualquer site aberto no navegador
 * alcança o localhost da pessoa. Por isso todo pedido confere `Host`, contra
 * domínio de fora que aponte para cá, e todo comando confere `Origin`.
 */

export type ChatServerOptions = {
  readonly fake: FakeMeta
  readonly shops: ShopDirectory
  readonly model: ChatModel
  /** Ausente: porta livre qualquer. */
  readonly port?: number
}

export type ChatServer = {
  readonly url: string
  /** Redesenha a tela: algo de fora da conversa mudou, como o custo. */
  refresh(): void
  stop(): Promise<void>
}

const HOST = '127.0.0.1'
const MAX_BODY_BYTES = 64 * 1024
const MAX_TEXT_LENGTH = 4096
const MAX_BATCH = 10
/** Dentro das 24 horas da Meta. */
const MAX_DELAY_MINUTES = 23 * 60

const PAGE_FILES: Record<string, { readonly file: string; readonly type: string }> = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/chat.css': { file: 'chat.css', type: 'text/css; charset=utf-8' },
  '/chat.js': { file: 'chat.js', type: 'text/javascript; charset=utf-8' },
}

const SECURITY_HEADERS = {
  'content-security-policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cross-origin-resource-policy': 'same-origin',
  'cache-control': 'no-store',
}

type JsonReply = { readonly status: number; readonly body: unknown }

export async function startChatServer(options: ChatServerOptions): Promise<ChatServer> {
  if (process.env['NODE_ENV'] === 'production') {
    throw new Error('O chat local não roda em produção.')
  }

  const session = createChatSession(options)
  await session.loadShops()
  const streams = new Set<ServerResponse>()
  let isBroadcastPending = false

  function broadcast(): void {
    if (isBroadcastPending) return
    isBroadcastPending = true
    setImmediate(() => {
      isBroadcastPending = false
      for (const stream of streams) writeState(stream, session)
    })
  }
  session.onChange(broadcast)

  const server = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      logFailure('O chat local falhou', error)
      if (response.headersSent) return response.destroy()
      reply(response, { status: 500, body: { error: 'O chat local falhou. Veja o terminal.' } })
    })
  })

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const { port } = server.address() as AddressInfo
    const origins = [`http://${HOST}:${port}`, `http://localhost:${port}`]
    if (!origins.includes(`http://${request.headers.host ?? ''}`)) {
      return reply(response, { status: 403, body: { error: 'Endereço recusado.' } })
    }

    const path = new URL(request.url ?? '/', origins[0]).pathname
    if (request.method === 'GET') {
      if (path === '/api/state') return openStream(request, response)
      const page = PAGE_FILES[path]
      if (page === undefined)
        return reply(response, { status: 404, body: { error: 'Não existe.' } })
      const content = await readFile(new URL(`./page/${page.file}`, import.meta.url))
      response.writeHead(200, { ...SECURITY_HEADERS, 'content-type': page.type }).end(content)
      return
    }

    /* Sem `Origin` também recusa: todo navegador o manda em POST. */
    const isFromOurPage =
      request.headers.origin === `http://${request.headers.host}` &&
      request.headers['content-type'] === 'application/json'
    if (request.method !== 'POST' || !isFromOurPage) {
      return reply(response, { status: 403, body: { error: 'Pedido de outra página recusado.' } })
    }

    const body = await readJson(request)
    if (body === undefined) {
      return reply(response, { status: 400, body: { error: 'Pedido ilegível.' } })
    }
    try {
      reply(response, await runCommand(session, path, body))
    } catch (error) {
      if (!(error instanceof ChatRequestError)) throw error
      reply(response, { status: 400, body: { error: error.message } })
    }
  }

  function openStream(request: IncomingMessage, response: ServerResponse): void {
    response.writeHead(200, { ...SECURITY_HEADERS, 'content-type': 'text/event-stream' })
    streams.add(response)
    request.on('close', () => streams.delete(response))
    writeState(response, session)
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.port ?? 0, HOST, () => {
      server.off('error', reject)
      resolve()
    })
  })

  return {
    url: `http://${HOST}:${(server.address() as AddressInfo).port}`,
    refresh: broadcast,
    stop: () =>
      new Promise((resolve) => {
        session.close()
        server.close(() => resolve())
        server.closeAllConnections()
      }),
  }
}

async function runCommand(
  session: ChatSession,
  path: string,
  body: Readonly<Record<string, unknown>>,
): Promise<JsonReply> {
  const done = { status: 200, body: {} }
  switch (path) {
    case '/api/shops/find': {
      const phone = phoneIn(body)
      return { status: 200, body: { phone, shop: (await session.findShop(phone)) ?? null } }
    }
    case '/api/shops/create':
      return { status: 201, body: { shop: await session.createShop() } }
    case '/api/messages':
      return inBackground(session.send(phoneIn(body), textIn(body['text']), delayIn(body)))
    case '/api/messages/together':
      return inBackground(session.sendTogether(phoneIn(body), textsIn(body)))
    case '/api/messages/choose':
      return inBackground(
        session.choose(phoneIn(body), textIn(body['messageId']), textIn(body['optionId'])),
      )
    case '/api/messages/redeliver':
      return inBackground(session.redeliver(phoneIn(body), textIn(body['messageId'])))
    case '/api/meta/outage':
      await session.setOutage(flagIn(body))
      return done
    case '/api/meta/limit':
      session.setLimited(flagIn(body))
      return done
    case '/api/meta/number':
      session.setOnWhatsApp(phoneIn(body), flagIn(body))
      return done
    case '/api/meta/window':
      if (flagIn(body)) session.openWindow(phoneIn(body))
      else session.closeWindow()
      return done
    default:
      return { status: 404, body: { error: 'Não existe.' } }
  }
}

/**
 * O turno leva segundos, e a tela o acompanha pelo estado: a resposta não espera
 * por ele. Só o pedido recusado de cara volta como erro.
 */
async function inBackground(turn: Promise<void>): Promise<JsonReply> {
  const started = new Promise<void>((resolve) => setImmediate(resolve))
  turn.catch((error: unknown) => {
    if (!(error instanceof ChatRequestError)) logFailure('A entrega do chat local falhou', error)
  })
  await Promise.race([turn, started])
  return { status: 202, body: {} }
}

/** Só o tipo e o código: a mensagem do erro pode citar o número ou o texto dela. */
function logFailure(what: string, error: unknown): void {
  const { name, code } = error as { readonly name?: string; readonly code?: string }
  console.error(`${what} (${[name, code].filter(Boolean).join(', ')}).`)
}

function phoneIn(body: Readonly<Record<string, unknown>>): string {
  const digits = typeof body['phone'] === 'string' ? body['phone'].replace(/\D/g, '') : ''
  const phone = digits.length === 10 || digits.length === 11 ? `55${digits}` : digits
  if (!/^\d{12,15}$/.test(phone)) {
    throw new ChatRequestError('Informe o celular com DDD, como 41 98888-7777.')
  }
  return phone
}

function textIn(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ChatRequestError('Escreva uma mensagem.')
  }
  if (value.length > MAX_TEXT_LENGTH) {
    throw new ChatRequestError(`A mensagem passa de ${MAX_TEXT_LENGTH} caracteres.`)
  }
  return value
}

function textsIn({ texts }: Readonly<Record<string, unknown>>): readonly string[] {
  if (!Array.isArray(texts) || texts.length === 0 || texts.length > MAX_BATCH) {
    throw new ChatRequestError(`Escreva de 1 a ${MAX_BATCH} linhas.`)
  }
  return texts.map(textIn)
}

function delayIn({ delayMinutes = 0 }: Readonly<Record<string, unknown>>): number {
  const isValid =
    typeof delayMinutes === 'number' && delayMinutes >= 0 && delayMinutes <= MAX_DELAY_MINUTES
  if (!isValid) throw new ChatRequestError('Atraso inválido.')
  return delayMinutes
}

function flagIn({ value }: Readonly<Record<string, unknown>>): boolean {
  if (typeof value !== 'boolean') throw new ChatRequestError('Pedido ilegível.')
  return value
}

function writeState(stream: ServerResponse, session: ChatSession): void {
  /* JSON não tem quebra de linha crua, e por isso cabe em um `data:`. */
  stream.write(`data: ${JSON.stringify(session.state())}\n\n`)
}

function reply(response: ServerResponse, { status, body }: JsonReply): void {
  response.writeHead(status, { ...SECURITY_HEADERS, 'content-type': 'application/json' })
  response.end(JSON.stringify(body))
}

async function readJson(
  request: IncomingMessage,
): Promise<Readonly<Record<string, unknown>> | undefined> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    size += (chunk as Buffer).length
    if (size > MAX_BODY_BYTES) return undefined
    chunks.push(chunk as Buffer)
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}
