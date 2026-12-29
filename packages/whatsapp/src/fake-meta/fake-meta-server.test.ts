import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { pedidoDeTexto, verificarContratoDoRemetente } from '../message-sender-contract.js'
import { criarRemetenteMeta, responderVerificacao } from '../meta-sender.js'
import { graphError, startFakeMeta, type FakeMeta, type InterceptSend } from './index.js'

/**
 * O Fake contra o adapter de verdade, por HTTP — NR-418, spec 015 FR-007.
 *
 * Fake errado aprova codigo errado: por isso ele passa na mesma suite do
 * remetente, e o corpo que ele entrega e comparado com a referencia da Meta.
 */

const PHONE_NUMBER_ID = '123456789'
const API_TOKEN = 'token-de-teste'
const APP_SECRET = 'app-secret-de-teste'
const VERIFY_TOKEN = 'verify-de-teste'
const OWNER = '5541988887777'
/** O destino de `pedidoDeTexto`, com o pais. */
const CUSTOMER = '5541999990000'
const HOUR_MS = 60 * 60 * 1000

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
  fake.openServiceWindow(CUSTOMER)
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

describe('o que a Meta recusa — NR-419', () => {
  it('texto livre so sai ate 24 horas depois da ultima mensagem do numero', async () => {
    fake.advanceTime(23 * HOUR_MS)
    const inside = await sender().sendText(pedidoDeTexto({ idempotencyKey: 'dentro' }))
    fake.advanceTime(2 * HOUR_MS)
    const outside = await sender().sendText(pedidoDeTexto({ idempotencyKey: 'fora' }))

    expect(inside.status).toBe('sent')
    expect(outside).toMatchObject({ status: 'rejected', reason: 'outside_service_window' })
    expect(fake.sent).toHaveLength(1)
  })

  it('mensagem nova reabre a janela depois das 24 horas, e reentrega nao — TRI-055', async () => {
    const { url } = await startWebhook()
    await fake.connectWebhook(url, VERIFY_TOKEN)
    const first = await fake.sendText({ from: OWNER, text: 'oi' })
    const tryToSend = async (idempotencyKey: string) =>
      (await sender().sendText(pedidoDeTexto({ to: OWNER, idempotencyKey }))).status

    fake.advanceTime(25 * HOUR_MS)
    await fake.redeliver(first.messageId)
    expect(await tryToSend('reentrega')).toBe('rejected')

    await fake.sendText({ from: OWNER, text: 'oi de novo' })
    expect(await tryToSend('mensagem nova')).toBe('sent')

    fake.advanceTime(25 * HOUR_MS)
    expect(await tryToSend('outro dia')).toBe('rejected')
  })

  it('numero que nunca escreveu esta fora da janela', async () => {
    expect(await sender().sendText(pedidoDeTexto({ to: '41911112222' }))).toMatchObject({
      reason: 'outside_service_window',
    })
  })

  it('a mensagem que chega ao webhook abre a janela, e a forjada nao', async () => {
    const { url } = await startWebhook()
    await fake.connectWebhook(url, VERIFY_TOKEN)

    await fake.sendText({ from: OWNER, text: 'oi' }, { appSecret: 'forjado' })
    const afterForged = await sender().sendText(pedidoDeTexto({ to: OWNER }))
    await fake.sendText({ from: OWNER, text: 'oi' })
    const afterReal = await sender().sendText(pedidoDeTexto({ to: OWNER }))

    expect([afterForged.status, afterReal.status]).toEqual(['rejected', 'sent'])
  })

  it('numero sem WhatsApp', async () => {
    fake.removeFromWhatsApp(CUSTOMER)

    expect(await sender().sendText(pedidoDeTexto())).toMatchObject({ reason: 'not_on_whatsapp' })
    expect(fake.sent).toEqual([])
  })

  it('limite de envio, ate alguem o tirar', async () => {
    fake.limitSends(1)
    const first = await sender().sendText(pedidoDeTexto())
    const second = await sender().sendText(pedidoDeTexto())
    fake.limitSends(undefined)
    const third = await sender().sendText(pedidoDeTexto())

    expect([first.status, second.status, third.status]).toEqual(['sent', 'rejected', 'sent'])
    expect(second).toMatchObject({ reason: 'rate_limited' })
  })

  it('na queda o envio lanca, e na volta o endereco e o estado sao os mesmos', async () => {
    const adapter = sender()
    await fake.goDown()
    await expect(adapter.sendText(pedidoDeTexto())).rejects.toThrow()
    await fake.comeBack()

    expect(await adapter.sendText(pedidoDeTexto())).toMatchObject({ status: 'sent' })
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
      messages: [
        {
          providerMessageId: delivery.messageId,
          from: OWNER,
          text: 'quanto tenho de café? ☕',
          receivedAt: '2026-12-22T12:00:00.000Z',
        },
      ],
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

  it('o toque em um botao chega como resposta interativa, e o adapter le o titulo', async () => {
    const { url, received } = await startWebhook()
    await fake.connectWebhook(url, VERIFY_TOKEN)

    const { status } = await fake.sendBatch([
      {
        from: OWNER,
        reply: { type: 'button_reply', id: 'sim', title: 'Pode' },
        inReplyTo: 'wamid.pergunta',
      },
    ])

    expect(status).toBe(200)
    const body = JSON.parse(received[0]!.raw) as {
      entry: { changes: { value: { messages: Record<string, unknown>[] } }[] }[]
    }
    const [message] = body.entry[0]!.changes[0]!.value.messages
    expect(message).toMatchObject({
      type: 'interactive',
      context: { from: '554130000000', id: 'wamid.pergunta' },
      interactive: { type: 'button_reply', button_reply: { id: 'sim', title: 'Pode' } },
    })
    expect(message).not.toHaveProperty('text')
    expect(sender().readInbound(received[0]!.raw, received[0]!.signature)).toMatchObject({
      status: 'accepted',
      messages: [{ text: 'Pode' }],
    })
  })

  it('repete a entrega com os mesmos bytes', async () => {
    const { url, received } = await startWebhook()
    await fake.connectWebhook(url, VERIFY_TOKEN)

    const { messageId } = await fake.sendText({ from: OWNER, text: 'oi' })
    await fake.redeliver(messageId)

    expect(received).toHaveLength(2)
    expect(received[1]).toEqual(received[0])
    await expect(fake.redeliver('wamid.inventado')).rejects.toThrow(/nunca entregou/)
  })

  it.each([
    ['messages', { entries: 1, changes: 1, messages: 2 }],
    ['changes', { entries: 1, changes: 3, messages: 1 }],
    ['entry', { entries: 3, changes: 1, messages: 1 }],
  ] as const)('junta mensagens e recibo em %s', async (groupedBy, expected) => {
    const { url, received } = await startWebhook()
    await fake.connectWebhook(url, VERIFY_TOKEN)

    const { messageIds } = await fake.sendBatch(
      [
        { from: OWNER, text: 'um' },
        { messageId: 'wamid.nossa', to: OWNER, status: 'failed', errorCode: 131047 },
        { from: CUSTOMER, text: 'dois' },
      ],
      { groupedBy },
    )

    const { entry } = JSON.parse(received[0]!.raw) as {
      entry: { changes: { value: { messages?: { id: string }[]; statuses?: unknown[] } }[] }[]
    }
    const values = entry.flatMap(({ changes }) => changes.map(({ value }) => value))
    expect({
      entries: entry.length,
      changes: entry[0]?.changes.length,
      messages: values[0]?.messages?.length,
    }).toEqual(expected)
    expect(values.flatMap(({ messages = [] }) => messages.map(({ id }) => id))).toEqual(messageIds)
    expect(values.flatMap(({ statuses = [] }) => statuses)).toMatchObject([
      { id: 'wamid.nossa', status: 'failed', recipient_id: OWNER, errors: [{ code: 131047 }] },
    ])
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

describe('botoes e listas que saem', () => {
  const post = (interactive: unknown) =>
    fetch(`${fake.url}/v25.0/${PHONE_NUMBER_ID}/messages`, {
      method: 'POST',
      headers: { authorization: `Bearer ${API_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: CUSTOMER,
        type: 'interactive',
        interactive,
      }),
    })
  const button = (id: string, title: string) => ({ type: 'reply', reply: { id, title } })
  const buttons = (...list: unknown[]) => ({
    type: 'button',
    body: { text: 'Posso?' },
    action: { buttons: list },
  })
  const list = (rows: unknown[]) => ({
    type: 'list',
    body: { text: 'Qual deles?' },
    action: { button: 'Escolher', sections: [{ rows }] },
  })

  it('guarda o que da para tocar', async () => {
    expect((await post(buttons(button('s', 'Pode'), button('n', 'Não')))).status).toBe(200)
    expect((await post(list([{ id: '1', title: 'Café', description: 'R$ 25,00' }]))).status).toBe(
      200,
    )

    expect(fake.sent).toMatchObject([
      {
        type: 'interactive',
        text: 'Posso?',
        interactive: { replyType: 'button_reply', options: [{ id: 's' }, { id: 'n' }] },
      },
      {
        text: 'Qual deles?',
        interactive: {
          replyType: 'list_reply',
          options: [{ id: '1', title: 'Café', description: 'R$ 25,00' }],
        },
      },
    ])
  })

  it.each([
    ['quatro botoes', buttons(...['a', 'b', 'c', 'd'].map((id) => button(id, id)))],
    ['botao de 21 letras', buttons(button('a', 'x'.repeat(21)))],
    ['botoes com o mesmo nome', buttons(button('a', 'Pode'), button('b', 'Pode'))],
    [
      'lista de onze itens',
      list(Array.from({ length: 11 }, (_, i) => ({ id: `${i}`, title: 'a' }))),
    ],
    ['lista vazia', list([])],
    ['tipo que nao existe', { type: 'carrossel' }],
  ])('recusa como a Meta: %s', async (_name, interactive) => {
    expect((await post(interactive)).status).toBe(400)
    expect(fake.sent).toEqual([])
  })
})

describe('recusa', () => {
  it('avisa quem ouve, e o numero devolvido volta a receber', async () => {
    const refused: (string | null)[] = []
    fake.onRefused((message) => refused.push(message.text))

    fake.removeFromWhatsApp(CUSTOMER)
    const first = await sender().sendText(pedidoDeTexto({ body: 'um', idempotencyKey: 'um' }))
    fake.returnToWhatsApp(CUSTOMER)
    const second = await sender().sendText(pedidoDeTexto({ body: 'dois', idempotencyKey: 'dois' }))

    expect([first.status, second.status]).toEqual(['rejected', 'sent'])
    expect(refused).toEqual(['um'])
  })
})

describe('esperar a resposta', () => {
  it('resolve quando a mensagem sai, e ignora a de outro numero', async () => {
    fake.openServiceWindow('5541911112222')
    const waiting = fake.waitForMessages('5541999990000', 1)
    await sender().sendText(pedidoDeTexto({ to: '41911112222', idempotencyKey: 'outra' }))
    await sender().sendText(pedidoDeTexto({ body: 'esta' }))

    expect((await waiting).map((message) => message.text)).toEqual(['esta'])
  })

  it('falha dizendo quantas sairam, em vez de esperar para sempre', async () => {
    await expect(fake.waitForMessages('5541999990000', 1, 20)).rejects.toThrow(/saiu 0/)
  })
})
