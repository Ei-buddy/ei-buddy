import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { pedidoDeTexto, verificarContratoDoRemetente } from '../message-sender-contract.js'
import { criarRemetenteMeta, responderVerificacao } from '../meta-sender.js'
import { graphError, startFakeMeta, type FakeMeta, type InterceptSend } from './index.js'

/**
 * O Fake contra o adapter de verdade, por HTTP — NR-318, spec 015 FR-007.
 *
 * Fake errado aprova codigo errado: por isso ele passa na mesma suite do
 * remetente, e o corpo que ele entrega e comparado com a referencia da Meta.
 */

const PHONE_NUMBER_ID = '123456789'
const API_TOKEN = 'token-de-teste'
const APP_SECRET = 'app-secret-de-teste'
const VERIFY_TOKEN = 'verify-de-teste'
const OWNER = '5541988887777'

let fake: FakeMeta
let webhook: Server | undefined

const start = (interceptSend?: InterceptSend) =>
  startFakeMeta({
    phoneNumberId: PHONE_NUMBER_ID,
    apiToken: API_TOKEN,
    appSecret: APP_SECRET,
    ...(interceptSend === undefined ? {} : { interceptSend }),
  })

const sender = (overrides: { apiToken?: string; phoneNumberId?: string } = {}) =>
  criarRemetenteMeta({
    phoneNumberId: PHONE_NUMBER_ID,
    apiToken: API_TOKEN,
    webhookSecret: APP_SECRET,
    baseUrl: fake.url,
    ...overrides,
  })

/** Webhook minimo que le com o adapter real e guarda o que recebeu. */
async function startWebhook() {
  const received: { raw: string; signature: string }[] = []
  webhook = createServer((request, response) => {
    if (request.method === 'GET') {
      const query = new URL(request.url ?? '', 'http://localhost').searchParams
      const challenge = responderVerificacao(
        {
          mode: query.get('hub.mode') ?? '',
          token: query.get('hub.verify_token') ?? '',
          challenge: query.get('hub.challenge') ?? '',
        },
        VERIFY_TOKEN,
      )
      response.writeHead(challenge === undefined ? 403 : 200).end(challenge)
      return
    }
    let raw = ''
    request.setEncoding('utf8')
    request.on('data', (chunk: string) => (raw += chunk))
    request.on('end', () => {
      const signature = String(request.headers['x-hub-signature-256'])
      received.push({ raw, signature })
      const { status } = sender().readInbound(raw, signature)
      response.writeHead(status === 'accepted' ? 200 : 401).end()
    })
  })
  await new Promise<void>((resolve) => webhook!.listen(0, '127.0.0.1', resolve))
  const { port } = webhook.address() as AddressInfo
  return { url: `http://127.0.0.1:${port}/webhooks/whatsapp`, received }
}

beforeEach(async () => {
  fake = await start()
})

afterEach(async () => {
  await fake.stop()
  webhook?.closeAllConnections()
  webhook?.close()
  webhook = undefined
})

verificarContratoDoRemetente('adapter da Meta contra o Fake WhatsApp', () => sender())

describe('o que chega da nossa ponta', () => {
  it('guarda o texto e devolve ao adapter o id da mensagem guardada', async () => {
    const result = await sender().sendText(pedidoDeTexto({ body: 'Tem 7 cafés.' }))

    expect(fake.sent).toMatchObject([{ to: '5541999990000', type: 'text', text: 'Tem 7 cafés.' }])
    expect(result).toMatchObject({ status: 'sent', messageId: fake.sent[0]?.id })
  })

  it('token errado e recusado, e nada conta como enviado', async () => {
    await expect(sender({ apiToken: 'outro' }).sendText(pedidoDeTexto())).rejects.toThrow(/190/)
    expect(fake.sent).toEqual([])
  })

  it('numero que nao e o nosso e recusado', async () => {
    await expect(sender({ phoneNumberId: '999' }).sendText(pedidoDeTexto())).rejects.toThrow(/100/)
    expect(fake.sent).toEqual([])
  })

  it('texto acima do limite da Meta e recusado', async () => {
    const tooLong = pedidoDeTexto({ body: 'a'.repeat(4_097) })

    await expect(sender().sendText(tooLong)).rejects.toThrow(/100/)
    expect(fake.sent).toEqual([])
  })

  it('a recusa montada por quem testa chega ao adapter como a da Meta', async () => {
    await fake.stop()
    fake = await start(() => graphError(400, 131026, 'Message undeliverable'))

    expect(await sender().sendText(pedidoDeTexto())).toMatchObject({
      status: 'rejected',
      reason: 'not_on_whatsapp',
    })
    expect(fake.sent).toEqual([])
  })
})

describe('o que o Fake entrega ao webhook', () => {
  it('o adapter le a mensagem, com acento, no instante em que foi escrita', async () => {
    const { url, received } = await startWebhook()
    await fake.connectWebhook(url, VERIFY_TOKEN)

    const delivery = await fake.sendText({
      from: OWNER,
      text: 'quanto tenho de café? ☕',
      sentAt: new Date('2026-12-22T12:00:00.000Z'),
    })

    expect(delivery.status).toBe(200)
    const [{ raw, signature }] = received as [{ raw: string; signature: string }]
    /* Escapado, como a Meta assina. */
    expect(raw).toContain('caf\\u00e9')
    expect(sender().readInbound(raw, signature)).toMatchObject({
      status: 'accepted',
      message: {
        providerMessageId: delivery.messageId,
        from: OWNER,
        text: 'quanto tenho de café? ☕',
        receivedAt: '2026-12-22T12:00:00.000Z',
      },
    })
  })

  it('o corpo tem os campos da referencia oficial, e so eles', async () => {
    const { url, received } = await startWebhook()
    await fake.connectWebhook(url, VERIFY_TOKEN)
    await fake.sendText({ from: OWNER, text: 'oi' })

    expect(JSON.parse(received[0]!.raw)).toStrictEqual({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: expect.stringMatching(/^\d+$/),
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: {
                  display_phone_number: '554130000000',
                  phone_number_id: PHONE_NUMBER_ID,
                },
                contacts: [
                  {
                    profile: { name: 'Lojista de Teste' },
                    wa_id: OWNER,
                    user_id: expect.stringMatching(/^BR\.\w+$/),
                  },
                ],
                messages: [
                  {
                    from: OWNER,
                    from_user_id: expect.stringMatching(/^BR\.\w+$/),
                    id: expect.stringMatching(/^wamid\./),
                    timestamp: expect.stringMatching(/^\d{10}$/),
                    type: 'text',
                    text: { body: 'oi' },
                  },
                ],
              },
            },
          ],
        },
      ],
    })
  })

  it('assinado com outro segredo, o adapter recusa', async () => {
    const { url } = await startWebhook()
    await fake.connectWebhook(url, VERIFY_TOKEN)

    const forged = await fake.sendText({ from: OWNER, text: 'oi' }, { appSecret: 'forjado' })

    expect(forged.status).toBe(401)
  })

  it('nao cadastra webhook que recusa o verify token', async () => {
    const { url } = await startWebhook()

    await expect(fake.connectWebhook(url, 'errado')).rejects.toThrow(/403/)
    await expect(fake.sendText({ from: OWNER, text: 'oi' })).rejects.toThrow(/connectWebhook/)
  })

  it('lido e digitando so valem para mensagem que existe', async () => {
    const { url } = await startWebhook()
    await fake.connectWebhook(url, VERIFY_TOKEN)
    const { messageId } = await fake.sendText({ from: OWNER, text: 'oi' })

    await sender().markRead('wamid.inventado')
    await sender().markRead(messageId)
    await sender().showTyping(messageId)

    expect(fake.presence).toEqual([
      { messageId, kind: 'read' },
      { messageId, kind: 'typing' },
    ])
  })
})

describe('esperar a resposta', () => {
  it('resolve quando a mensagem sai, e ignora a de outro numero', async () => {
    const waiting = fake.waitForMessages('5541999990000', 1)
    await sender().sendText(pedidoDeTexto({ to: '41911112222', idempotencyKey: 'outra' }))
    await sender().sendText(pedidoDeTexto({ body: 'esta' }))

    expect((await waiting).map((message) => message.text)).toEqual(['esta'])
  })

  it('falha dizendo quantas sairam, em vez de esperar para sempre', async () => {
    await expect(fake.waitForMessages('5541999990000', 1, 20)).rejects.toThrow(/saiu 0/)
  })
})
