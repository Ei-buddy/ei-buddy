import { createServer, request as httpRequest, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { criarRemetenteMeta, responderVerificacao } from '../../meta-sender.js'
import { startFakeMeta, type FakeMeta } from '../index.js'
import { startChatServer, type ChatServer, type ChatShop, type ChatState } from './index.js'

/**
 * A tela do chat local por HTTP, com o Fake e o adapter de verdade — NR-420.
 *
 * No lugar da api fica um webhook que repete a mensagem de volta. A conversa com
 * o Buddy de verdade está em `apps/api/src/e2e/chat-local.test.ts`.
 */

const CREDENTIALS = { phoneNumberId: '123456789', apiToken: 'token-de-teste' }
const APP_SECRET = 'app-secret-de-teste'
const OWNER = '5541988887777'
const STRANGER = '5541911112222'
const SHOP: ChatShop = { phone: OWNER, name: 'Loja do Teste', ownerName: 'Dona' }

let fake: FakeMeta
let chat: ChatServer
let webhook: Server

async function startEchoWebhook(): Promise<string> {
  const sender = criarRemetenteMeta({
    ...CREDENTIALS,
    webhookSecret: APP_SECRET,
    baseUrl: fake.url,
  })
  const processed = new Set<string>()
  webhook = createServer((request, response) => {
    if (request.method === 'GET') {
      const query = new URL(request.url ?? '', 'http://localhost').searchParams
      response.end(
        responderVerificacao(
          {
            mode: query.get('hub.mode') ?? '',
            token: query.get('hub.verify_token') ?? '',
            challenge: query.get('hub.challenge') ?? '',
          },
          'verify',
        ),
      )
      return
    }
    void (async () => {
      let raw = ''
      for await (const chunk of request) raw += String(chunk)
      const read = sender.readInbound(raw, String(request.headers['x-hub-signature-256']))
      if (read.status !== 'accepted') return response.writeHead(401).end()
      try {
        for (const message of read.messages) {
          if (message.from === STRANGER || processed.has(message.providerMessageId)) continue
          await sender.sendText({
            companyId: 'emp-A',
            to: message.from,
            body: `eco: ${message.text ?? 'sem texto'}`,
            consent: { basis: 'service_reply', inboundAt: message.receivedAt },
            idempotencyKey: message.providerMessageId,
            requestedAt: new Date().toISOString(),
          })
          processed.add(message.providerMessageId)
        }
        return response.writeHead(200).end()
      } catch {
        return response.writeHead(500).end()
      }
    })()
  })
  await new Promise<void>((resolve) => webhook.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(webhook.address() as AddressInfo).port}/webhooks/whatsapp`
}

beforeEach(async () => {
  fake = await startFakeMeta({ ...CREDENTIALS, appSecret: APP_SECRET })
  await fake.connectWebhook(await startEchoWebhook(), 'verify')
  const shops: ChatShop[] = []
  chat = await startChatServer({
    fake,
    shops: {
      list: async () => shops,
      find: async (phone) => (phone === OWNER ? SHOP : undefined),
      create: async () => {
        shops.push(SHOP)
        return SHOP
      },
    },
    model: { kind: 'double', title: 'Modelo dublê', notice: 'Sem custo.', phrases: [] },
  })
})

afterEach(async () => {
  await chat.stop()
  await fake.stop()
  webhook.closeAllConnections()
  webhook.close()
  vi.unstubAllEnvs()
})

async function command(path: string, body: unknown = {}, headers: Record<string, string> = {}) {
  const response = await fetch(`${chat.url}/api/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: chat.url, ...headers },
    body: JSON.stringify(body),
  })
  return { status: response.status, body: (await response.json()) as Record<string, unknown> }
}

/** O primeiro aviso do canal de estado, que é o que a tela desenha. */
async function readState(): Promise<ChatState> {
  const abort = new AbortController()
  const response = await fetch(`${chat.url}/api/state`, { signal: abort.signal })
  const reader = response.body!.getReader()
  let received = ''
  while (!received.includes('\n\n')) {
    received += Buffer.from((await reader.read()).value ?? []).toString('utf8')
  }
  abort.abort()
  return JSON.parse(received.slice('data: '.length)) as ChatState
}

const entries = async (phone = OWNER) => (await readState()).conversations[phone]?.entries ?? []
const texts = async () => (await entries()).map((entry) => `${entry.kind}: ${entry.text}`)

async function settled(count: number, phone = OWNER) {
  await vi.waitFor(async () => {
    const list = await entries(phone)
    expect(list.length).toBeGreaterThanOrEqual(count)
    expect(list.some((entry) => entry.kind === 'owner' && entry.delivery === 'sending')).toBe(false)
  })
  return entries(phone)
}

describe('conversa', () => {
  it('a mensagem vai pelo webhook, e a resposta aparece na tela', async () => {
    expect((await command('messages', { phone: '41 98888-7777', text: 'oi' })).status).toBe(202)

    expect(await settled(2)).toMatchObject([
      { kind: 'owner', text: 'oi', delivery: 'delivered' },
      { kind: 'buddy', text: 'eco: oi' },
    ])
  })

  it('varias juntas, e com atraso', async () => {
    await command('messages/together', { phone: OWNER, texts: ['um', 'dois'] })
    await settled(4)
    await command('messages', { phone: OWNER, text: 'tarde', delayMinutes: 5 })

    const late = (await settled(6)).find((entry) => entry.text === 'tarde')
    const ageMinutes = (Date.now() - Date.parse(late!.at)) / 60_000
    expect(ageMinutes).toBeGreaterThan(4.9)
    expect(fake.sent.map(({ text }) => text)).toEqual(['eco: um', 'eco: dois', 'eco: tarde'])
  })

  it('toca no botao que o Buddy mandou', async () => {
    fake.openServiceWindow(OWNER)
    await fetch(`${fake.url}/v25.0/${CREDENTIALS.phoneNumberId}/messages`, {
      method: 'POST',
      headers: { authorization: `Bearer ${CREDENTIALS.apiToken}` },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: OWNER,
        type: 'interactive',
        interactive: {
          type: 'button',
          body: { text: 'Posso?' },
          action: { buttons: [{ type: 'reply', reply: { id: 'sim', title: 'Pode' } }] },
        },
      }),
    })
    const [question] = await entries()
    expect(question).toMatchObject({ options: [{ id: 'sim', title: 'Pode' }] })

    const missing = { phone: OWNER, messageId: question!.id, optionId: 'outra' }
    expect((await command('messages/choose', missing)).status).toBe(400)
    await command('messages/choose', { ...missing, optionId: 'sim' })

    await settled(3)
    expect(await texts()).toEqual(['buddy: Posso?', 'owner: Pode', 'buddy: eco: sem texto'])
  })

  it('numero sem loja: diz que ninguem respondeu', async () => {
    await command('messages', { phone: STRANGER, text: 'oi' })

    expect(await settled(2, STRANGER)).toMatchObject([
      { delivery: 'delivered' },
      { kind: 'notice', text: 'A api aceitou, e o Buddy não respondeu.' },
    ])
    expect((await command('shops/find', { phone: STRANGER })).body).toMatchObject({ shop: null })
    expect((await command('shops/find', { phone: OWNER })).body).toMatchObject({ shop: SHOP })
  })

  it('a loja criada entra na lista', async () => {
    expect((await command('shops/create')).status).toBe(201)
    expect((await readState()).shops).toEqual([SHOP])
  })
})

describe('problemas da Meta', () => {
  it('duplicata: a tela diz que nao saiu resposta nova', async () => {
    await command('messages', { phone: OWNER, text: 'oi' })
    const [question] = await settled(2)

    await command('messages/redeliver', { phone: OWNER, messageId: question!.id })
    await settled(3)

    expect((await texts()).at(-1)).toBe('notice: "oi" foi entregue de novo: nenhuma resposta nova.')
    expect(fake.sent).toHaveLength(1)
  })

  it('queda e volta: falha, e a reentrega responde', async () => {
    await Promise.all([
      command('meta/outage', { value: true }),
      command('meta/outage', { value: true }),
    ])
    await command('messages', { phone: OWNER, text: 'oi' })
    const [question, notice] = await settled(2)
    expect(question).toMatchObject({ delivery: 'failed' })
    expect(notice?.text).toContain('500')
    expect((await readState()).meta.isDown).toBe(true)

    await command('meta/outage', { value: false })
    await command('messages/redeliver', { phone: OWNER, messageId: question!.id })
    await settled(4)
    expect((await texts()).slice(2)).toEqual([
      'buddy: eco: oi',
      'notice: "oi" foi entregue de novo: respostas novas: 1.',
    ])
  })

  it('limite, numero sem WhatsApp e janela de 24 horas: mostra a recusa e desfaz', async () => {
    await command('meta/limit', { value: true })
    await command('messages', { phone: OWNER, text: 'um' })
    await settled(2)
    await command('meta/limit', { value: false })

    await command('meta/number', { phone: OWNER, value: false })
    await command('messages', { phone: OWNER, text: 'dois' })
    const [, , second] = await settled(4)
    await command('meta/number', { phone: OWNER, value: true })

    await command('meta/outage', { value: true })
    await command('messages', { phone: OWNER, text: 'tres' })
    const third = (await settled(6)).find((entry) => entry.text === 'tres')
    await command('meta/outage', { value: false })
    await command('meta/window', { phone: OWNER, value: false })
    await command('messages/redeliver', { phone: OWNER, messageId: third!.id })
    await settled(8)
    await command('messages', { phone: OWNER, text: 'quatro' })
    await settled(10)

    expect(second).toMatchObject({ delivery: 'delivered' })
    const shown = (await texts()).filter((text) => text.includes('recusou'))
    expect(shown).toEqual([
      'notice: O WhatsApp recusou a resposta: o limite de envio acabou.',
      'notice: O WhatsApp recusou a resposta: o número não tem WhatsApp.',
      'notice: O WhatsApp recusou a resposta: passaram 24 horas desde a última mensagem dela.',
    ])
    expect(fake.sent.map(({ text }) => text)).toEqual(['eco: quatro'])
    expect((await readState()).meta).toEqual({
      isDown: false,
      isLimited: false,
      isWindowClosed: false,
    })
  })
})

describe('so a propria pagina manda', () => {
  const message = { phone: OWNER, text: 'oi' }

  it.each([
    ['outro site', { origin: 'https://exemplo.test' }],
    ['outra porta', { origin: 'http://127.0.0.1:1' }],
    ['pagina sem origem', { origin: 'null' }],
    ['formulario', { 'content-type': 'text/plain' }],
  ])('recusa %s, e nada chega ao Buddy', async (_name, headers) => {
    expect((await command('messages', message, headers)).status).toBe(403)
    expect(await entries()).toEqual([])
    expect(fake.sent).toEqual([])
  })

  it('recusa sem Origin, e dominio de fora que aponta para ca', async () => {
    const { port } = new URL(chat.url)
    const statusOf = (method: string, headers: Record<string, string>) =>
      new Promise((resolve, reject) => {
        httpRequest({ host: '127.0.0.1', port, path: '/api/messages', method, headers })
          .on('response', (response) => {
            response.resume()
            resolve(response.statusCode)
          })
          .on('error', reject)
          .end(method === 'POST' ? JSON.stringify(message) : undefined)
      })
    const json = { 'content-type': 'application/json' }
    const outside = `site-de-fora.test:${port}`

    expect(await statusOf('POST', json)).toBe(403)
    expect(await statusOf('GET', { host: outside })).toBe(403)
    expect(await statusOf('POST', { ...json, host: outside, origin: `http://${outside}` })).toBe(
      403,
    )
    expect(fake.sent).toEqual([])
  })

  it('so escuta em 127.0.0.1, sem CORS e com politica de conteudo', async () => {
    expect(new URL(chat.url).hostname).toBe('127.0.0.1')
    const page = await fetch(chat.url)
    expect(page.headers.get('access-control-allow-origin')).toBeNull()
    expect(page.headers.get('content-security-policy')).toContain("script-src 'self'")
    expect(page.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
  })

  it('nao serve arquivo fora da lista', async () => {
    for (const path of ['/chat-server.ts', '/..%2fchat-server.ts', '/page/index.html']) {
      expect((await fetch(`${chat.url}${path}`)).status).toBe(404)
    }
  })

  it('pedido malformado volta com explicacao', async () => {
    expect((await command('messages', { phone: '123', text: 'oi' })).body['error']).toContain('DDD')
    expect((await command('messages', { phone: OWNER, text: ' ' })).status).toBe(400)
    expect((await command('messages', { ...message, delayMinutes: -1 })).status).toBe(400)
    expect((await command('messages', [])).status).toBe(400)
    expect((await command('meta/outage', { value: 'sim' })).status).toBe(400)
  })

  it('nao sobe em producao', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    await expect(
      startChatServer({
        fake,
        shops: { list: async () => [], find: async () => undefined, create: async () => SHOP },
        model: { kind: 'double', title: '', notice: '', phrases: [] },
      }),
    ).rejects.toThrow(/produção/)
  })
})
