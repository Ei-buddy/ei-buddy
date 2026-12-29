import { randomInt } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { roteiroDoModelo, type EtapaRoteirizada } from '@na-regua/agent/test-support'
import { getClient, migrate } from '@na-regua/db'
import { startFakeMeta, type FakeMeta } from '@na-regua/whatsapp/fake-meta'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerErrorHandler } from '../plugins/error-handler.js'
import { generateRequestId } from '../plugins/logging.js'
import { registerSession } from '../plugins/session.js'
import { registerAuthRoutes } from '../routes/auth.js'
import {
  FRASE_DE_PEDIDO_PERDIDO,
  FRASE_PEDIDO_DE_TEXTO_WHATSAPP,
  registerWhatsAppWebhookRoutes,
} from '../routes/whatsapp-webhook.js'
import { nextSecond } from './next-second.js'

/**
 * O que a lojista recebe, e o que fica no banco, quando a Meta falha — NR-419,
 * spec 015 FR-003.
 *
 * O Fake fica no lugar da Meta e o modelo e o dublê; o resto e o de producao.
 * A pausa que junta a rajada so dura os 3 s de verdade nos testes dela.
 *
 * Sem `DATABASE_URL` a suite e pulada.
 */

const DATABASE_URL = process.env.DATABASE_URL
const MIGRATION_URL = process.env.DATABASE_MIGRATION_URL ?? DATABASE_URL

const WHATSAPP = {
  WHATSAPP_PROVIDER: 'meta',
  WHATSAPP_PHONE_NUMBER_ID: '123456789',
  WHATSAPP_API_TOKEN: 'token-de-teste',
  WHATSAPP_WEBHOOK_SECRET: 'app-secret-de-teste',
  WHATSAPP_VERIFY_TOKEN: 'verify-de-teste',
}

const MINUTE_MS = 60_000
const DAY_MS = 24 * 60 * MINUTE_MS
const SHORT_PAUSE_FACTOR = 0.1

function validCnpj(base12: string): string {
  const digit = (numbers: number[], weights: number[]): number => {
    const rest = numbers.reduce((sum, n, i) => sum + n * weights[i]!, 0) % 11
    return rest < 2 ? 0 : 11 - rest
  }
  const base = base12.split('').map(Number)
  const first = digit(base, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2])
  const second = digit([...base, first], [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2])
  return `${base12}${first}${second}`
}

const newPhone = () => `419${randomInt(10_000_000, 99_999_999)}`

const proposeProduct = (description: string): EtapaRoteirizada => ({
  tool: 'create_product',
  args: {
    description,
    unitOfMeasure: 'un',
    costPriceCents: 2_000,
    salePriceCents: 4_990,
    stock: 0,
    minStock: 0,
  },
})
const acceptProposal: EtapaRoteirizada = { tool: 'accept_proposal', args: {} }

describe.skipIf(!DATABASE_URL)('WhatsApp quando a Meta falha — NR-419', () => {
  const script: EtapaRoteirizada[] = []
  const model = roteiroDoModelo(script)
  const logs: string[] = []

  let fake: FakeMeta
  let composition: typeof import('../composition.js')
  let app: FastifyInstance | undefined
  let pauseFactor = SHORT_PAUSE_FACTOR
  let clockOffsetMs = 0

  const sql = () => getClient(DATABASE_URL!)
  /* O papel do banco local e superusuario e ignora RLS: o filtro e explicito. */
  const productsOf = async (companyId: string) => {
    const rows = await sql()<{ description: string }[]>`
      SELECT description FROM products WHERE company_id = ${companyId} ORDER BY created_at
    `
    return rows.map((row) => row.description)
  }
  /** Por mensagem, na ordem pedida: `undefined` se nem entrou na caixa. */
  const isProcessed = async (messageIds: readonly string[]) => {
    const rows = await sql()<{ event_id: string; processed_at: Date | null }[]>`
      SELECT event_id, processed_at FROM webhook_events
      WHERE provider = 'meta' AND event_id = ANY(${[...messageIds]})
    `
    const byId = new Map(rows.map((row) => [row.event_id, row.processed_at !== null]))
    return messageIds.map((id) => byId.get(id))
  }

  /** O que o modelo dublê vai dizer a partir de agora. */
  const modelAnswers = (...steps: EtapaRoteirizada[]) => {
    script.splice(model.chamadas.length, script.length, ...steps)
  }
  const received = (owner: string) =>
    fake.sent.filter((message) => message.to === owner).map((message) => message.text)

  async function newShop() {
    const cnpj = validCnpj(`${String(Date.now()).slice(-8)}${randomInt(1_000, 9_999)}`)
    const phone = newPhone()
    const signup = await app!.inject({
      method: 'POST',
      url: '/auth/signup',
      payload: {
        name: 'Dona da Loja',
        email: `dona-nr319@${cnpj}.local`,
        phone,
        secret: 'senha-de-teste',
        legalName: 'Loja das Falhas LTDA',
        cnpj,
        acceptedLegalTerms: true,
      },
    })
    expect(signup.statusCode).toBe(201)
    const [company] = await sql()<{ id: string }[]>`SELECT id FROM companies WHERE cnpj = ${cnpj}`
    return { owner: `55${phone}`, companyId: company!.id }
  }

  beforeAll(async () => {
    fake = await startFakeMeta({
      phoneNumberId: WHATSAPP.WHATSAPP_PHONE_NUMBER_ID,
      apiToken: WHATSAPP.WHATSAPP_API_TOKEN,
      appSecret: WHATSAPP.WHATSAPP_WEBHOOK_SECRET,
    })

    vi.stubEnv('API_URL', process.env.API_URL ?? 'http://localhost:3333')
    vi.stubEnv('JWT_SECRET', process.env.JWT_SECRET ?? 'segredo-que-o-e2e-nao-usa')
    vi.stubEnv('REDIS_URL', process.env.REDIS_URL ?? 'redis://localhost:6379')
    /* Sem chave nao ha como o modelo de verdade ser chamado. */
    vi.stubEnv('OPENAI_API_KEY', '')
    vi.stubEnv('WHATSAPP_API_BASE_URL', fake.url)
    for (const [name, value] of Object.entries(WHATSAPP)) vi.stubEnv(name, value)

    composition = await import('../composition.js')
    await migrate(MIGRATION_URL!)

    await startApi()
  }, 90_000)

  /** Sobe a api. Chamada de novo, e um reinicio: so o banco sobrevive. */
  async function startApi() {
    await app?.close()
    app = Fastify({
      genReqId: generateRequestId,
      logger: { level: 'info', stream: { write: (line: string) => void logs.push(line) } },
    })
    registerErrorHandler(app)
    const authDeps = composition.buildAuthDeps()
    registerSession(app, authDeps.sessions)
    registerAuthRoutes(app, authDeps)
    const agent = await composition.buildAgentDeps({ model: model.modelo })
    registerWhatsAppWebhookRoutes(app, {
      ...composition.buildWhatsAppWebhookDeps(agent),
      scheduler: {
        esperar: (ms) => new Promise((resolve) => setTimeout(resolve, ms * pauseFactor)),
      },
      agora: () => new Date(Date.now() + clockOffsetMs),
    })
    await app.listen({ port: 0, host: '127.0.0.1' })

    const { port } = app!.server.address() as AddressInfo
    await fake.connectWebhook(
      `http://127.0.0.1:${port}/webhooks/whatsapp`,
      WHATSAPP.WHATSAPP_VERIFY_TOKEN,
    )
  }

  beforeEach(() => {
    pauseFactor = SHORT_PAUSE_FACTOR
    clockOffsetMs = 0
    logs.length = 0
  })

  afterAll(async () => {
    await app?.close()
    await composition?.shutdown()
    await fake?.stop()
    vi.unstubAllEnvs()
  })

  describe('entrega', () => {
    it('duplicata do aceite, junto e depois: uma resposta e uma gravacao', async () => {
      const { owner, companyId } = await newShop()
      modelAnswers(proposeProduct('caneca'), { texto: 'Vou cadastrar a caneca. Posso?' })
      await fake.sendText({ from: owner, text: 'cadastra caneca, custo 20, vende a 49,90' })
      await nextSecond()

      modelAnswers(acceptProposal, { texto: 'Pronto, caneca cadastrada.' })
      const id = `wamid.aceite-${companyId}`
      const accepting = fake.sendText({ from: owner, text: 'pode', id })
      const statuses = await Promise.all([
        accepting,
        fake.redeliver(id),
        accepting.then(() => fake.redeliver(id)),
      ])

      expect(statuses.map(({ status }) => status)).toEqual([200, 200, 200])
      expect(received(owner)).toEqual([
        'Vou cadastrar a caneca. Posso?',
        'Pronto, caneca cadastrada.',
      ])
      expect(await productsOf(companyId)).toEqual(['caneca'])
    })

    it('foto em duplicata ao mesmo tempo: um pedido de texto so', async () => {
      const { owner } = await newShop()
      const id = `wamid.foto-${owner}`

      /* Sem texto, a foto chega ao webhook igual a uma mensagem em branco. */
      await Promise.all([fake.sendText({ from: owner, text: ' ', id }), fake.redeliver(id)])

      expect(received(owner)).toEqual([FRASE_PEDIDO_DE_TEXTO_WHATSAPP])
    })

    it('rajada: tres mensagens viram um pedido, com uma resposta', async () => {
      const { owner } = await newShop()
      pauseFactor = 1
      modelAnswers({ texto: 'Anotei as tres.' })
      const callsBefore = model.chamadas.length

      const deliveries = await Promise.all(
        ['cadastra ai', 'um boné', 'por 30 reais'].map((text) =>
          fake.sendText({ from: owner, text }),
        ),
      )

      expect(received(owner)).toEqual(['Anotei as tres.'])
      expect(model.chamadas).toHaveLength(callsBefore + 1)
      const prompt = JSON.stringify(model.chamadas.at(-1)?.prompt)
      for (const text of ['cadastra ai', 'um boné', 'por 30 reais']) expect(prompt).toContain(text)
      expect(await isProcessed(deliveries.map(({ messageId }) => messageId))).toEqual([
        true,
        true,
        true,
      ])
    })

    it('ordem trocada: o Buddy le as duas no mesmo pedido, e responde uma vez', async () => {
      const { owner } = await newShop()
      pauseFactor = 1
      modelAnswers({ texto: 'Entendi.' })
      const callsBefore = model.chamadas.length
      const now = Date.now()

      await Promise.all([
        fake.sendText({ from: owner, text: 'e 2 pães', sentAt: new Date(now) }),
        fake.sendText({ from: owner, text: 'vendi 1 café', sentAt: new Date(now - 5_000) }),
      ])

      expect(received(owner)).toEqual(['Entendi.'])
      expect(model.chamadas).toHaveLength(callsBefore + 1)
      /* Na ordem em que ela escreveu, e nao na que a Meta entregou — TRI-003. */
      const prompt = JSON.stringify(model.chamadas.at(-1)?.prompt)
      expect(prompt).toContain('vendi 1 café\\ne 2 pães')
    })

    it('mensagem com mais de 3 minutos de atraso: o Buddy nao le, e avisa que se perdeu', async () => {
      const { owner } = await newShop()
      const callsBefore = model.chamadas.length

      const late = await fake.sendText({
        from: owner,
        text: 'vendi 2 cafés',
        sentAt: new Date(Date.now() - 4 * MINUTE_MS),
      })

      expect(late.status).toBe(200)
      expect(received(owner)).toEqual([FRASE_DE_PEDIDO_PERDIDO])
      expect(logs.join('')).toMatch(/"atrasoMin":4/)
      expect(model.chamadas).toHaveLength(callsBefore)
      expect(await isProcessed([late.messageId])).toEqual([true])
    })

    it.each(['messages', 'changes', 'entry'] as const)(
      'lote em %s, com recibo e numeros diferentes: cada mensagem conta uma vez',
      async (groupedBy) => {
        const [first, second] = [await newShop(), await newShop()]
        const stranger = `55${newPhone()}`
        modelAnswers({ texto: 'Tudo certo.' }, { texto: 'Tudo certo.' })
        const callsBefore = model.chamadas.length

        const batch = await fake.sendBatch(
          [
            { messageId: 'wamid.nossa', to: first.owner, status: 'delivered' },
            { from: first.owner, text: 'primeira linha' },
            { from: stranger, text: 'oi?' },
            { from: second.owner, text: 'pergunta da vizinha' },
            { from: first.owner, text: 'segunda linha' },
          ],
          { groupedBy },
        )
        const repeated = await fake.redeliver(batch.messageIds[0]!)

        expect([batch.status, repeated.status]).toEqual([200, 200])
        expect(received(first.owner)).toEqual(['Tudo certo.'])
        expect(received(second.owner)).toEqual(['Tudo certo.'])
        expect(received(stranger)).toEqual([])
        expect(await isProcessed(batch.messageIds)).toEqual([true, undefined, true, true])

        const prompts = model.chamadas
          .slice(callsBefore)
          .map(({ prompt }) => JSON.stringify(prompt))
        expect(prompts).toHaveLength(2)
        expect(prompts.filter((prompt) => prompt.includes('pergunta da vizinha'))).toHaveLength(1)
        expect(
          prompts.filter((prompt) => prompt.includes('primeira linha\\nsegunda linha')),
        ).toHaveLength(1)
      },
    )

    it('numero sem vinculo: silencio, e nada fica no banco', async () => {
      const stranger = `55${newPhone()}`
      const callsBefore = model.chamadas.length
      const presenceBefore = fake.presence.length

      const delivery = await fake.sendText({ from: stranger, text: 'quanto vendi hoje?' })

      expect(delivery.status).toBe(200)
      expect(received(stranger)).toEqual([])
      expect(fake.presence).toHaveLength(presenceBefore)
      expect(model.chamadas).toHaveLength(callsBefore)
      expect(await isProcessed([delivery.messageId])).toEqual([undefined])
    })
  })

  describe('recusa', () => {
    const refusals = () =>
      logs
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter((line) => line['reason'] !== undefined)

    it('numero sem WhatsApp: ela nao recebe, e a recusa aparece no log', async () => {
      const { owner, companyId } = await newShop()
      fake.removeFromWhatsApp(owner)
      modelAnswers({ texto: 'Você vendeu R$ 10,00.' })

      const { status, messageId } = await fake.sendText({ from: owner, text: 'quanto vendi?' })

      expect(status).toBe(200)
      expect(received(owner)).toEqual([])
      expect(await isProcessed([messageId])).toEqual([true])
      expect(refusals()).toMatchObject([
        { reason: 'not_on_whatsapp', companyId, requestId: expect.any(String) },
      ])
      const raw = logs.join('')
      expect(raw).not.toContain(owner.slice(2))
      expect(raw).not.toMatch(/quanto vendi|Você vendeu/)
    })

    it('a Meta aceita e depois avisa que nao entregou: aparece no log — TRI-004', async () => {
      const { owner, companyId } = await newShop()
      modelAnswers({ texto: 'Você vendeu R$ 10,00.' })
      await fake.sendText({ from: owner, text: 'quanto vendi?' })
      const failed = { messageId: 'wamid.nossa', to: owner, status: 'failed' } as const

      const receipts = await fake.sendBatch([
        { ...failed, errorCode: 131_047 },
        { ...failed, errorCode: 999_999 },
      ])

      expect(receipts.status).toBe(200)
      expect(received(owner)).toEqual(['Você vendeu R$ 10,00.'])
      expect(refusals()).toMatchObject([
        { reason: 'outside_service_window', code: 131_047, companyId },
        { reason: null, code: 999_999, companyId },
      ])
      expect(logs.join('')).not.toContain(owner.slice(2))
    })

    it('mensagem de quem nao mostra o telefone: 200 e registro — TRI-001', async () => {
      const callsBefore = model.chamadas.length
      const value = {
        metadata: { display_phone_number: '554130000000' },
        messages: [
          {
            id: `wamid.sem-telefone-${Date.now()}`,
            from_user_id: 'BR.0123456789',
            timestamp: String(Math.floor(Date.now() / 1000)),
            type: 'text',
            text: { body: 'quanto vendi?' },
          },
        ],
      }

      const { status } = await fake.deliver({ entry: [{ changes: [{ value }] }] })

      expect(status).toBe(200)
      expect(model.chamadas).toHaveLength(callsBefore)
      expect(logs.join('')).toMatch(/"withoutPhone":1/)
      expect(logs.join('')).not.toMatch(/quanto vendi|BR\.0123456789/)
    })

    it('limite de envio: a resposta se perde com registro, e a proxima sai', async () => {
      const { owner, companyId } = await newShop()
      modelAnswers({ texto: 'Primeira.' }, { texto: 'Segunda.' })

      fake.limitSends(0)
      const limited = await fake.sendText({ from: owner, text: 'oi' })
      fake.limitSends(undefined)
      await fake.sendText({ from: owner, text: 'oi de novo' })

      expect(limited.status).toBe(200)
      expect(received(owner)).toEqual(['Segunda.'])
      expect(refusals()).toMatchObject([{ reason: 'rate_limited', companyId }])
    })
  })

  describe('queda do envio', () => {
    it('a pergunta feita na queda e respondida na volta, sem pensar de novo', async () => {
      const { owner } = await newShop()
      modelAnswers({ texto: 'Você tem 7 cafés.' }, { texto: 'OUTRA RESPOSTA' })
      const callsBefore = model.chamadas.length

      await fake.goDown()
      const failed = await fake.sendText({ from: owner, text: 'quanto tenho de café?' })
      const health = await app!.inject({ method: 'GET', url: '/webhooks/whatsapp' })
      const stillDown = await fake.redeliver(failed.messageId)
      await fake.comeBack()

      /* Fora do 200, a Meta entrega de novo por ate 7 dias. */
      expect([failed.status, stillDown.status]).toEqual([500, 500])
      expect(health.statusCode).toBe(403)
      expect(await isProcessed([failed.messageId])).toEqual([false])

      /* Bem depois do limite de 3 minutos da mensagem atrasada. */
      clockOffsetMs = 30 * MINUTE_MS
      expect((await fake.redeliver(failed.messageId)).status).toBe(200)
      expect((await fake.redeliver(failed.messageId)).status).toBe(200)

      expect(received(owner)).toEqual(['Você tem 7 cafés.'])
      expect(model.chamadas).toHaveLength(callsBefore + 1)
      expect(await isProcessed([failed.messageId])).toEqual([true])
    })

    it('queda depois de gravar: a reentrega so responde, e nao aceita outra proposta', async () => {
      const { owner, companyId } = await newShop()
      modelAnswers(proposeProduct('caneca'), { texto: 'Vou cadastrar a caneca. Posso?' })
      await fake.sendText({ from: owner, text: 'cadastra caneca, custo 20, vende a 49,90' })
      await nextSecond()

      modelAnswers(acceptProposal, { texto: 'Pronto, caneca cadastrada.' })
      await fake.goDown()
      const accepted = await fake.sendText({ from: owner, text: 'pode' })
      await fake.comeBack()
      expect(accepted.status).toBe(500)
      expect(await productsOf(companyId)).toEqual(['caneca'])

      modelAnswers(proposeProduct('boné'), { texto: 'Vou cadastrar o boné. Posso?' })
      await fake.sendText({ from: owner, text: 'cadastra boné, custo 20, vende a 49,90' })

      /* O "pode" era da caneca. Lido de novo, ele aceitaria o boné. */
      modelAnswers(acceptProposal, { texto: 'Pronto, boné cadastrado.' })
      expect((await fake.redeliver(accepted.messageId)).status).toBe(200)

      expect(await productsOf(companyId)).toEqual(['caneca'])
      expect(received(owner)).toEqual([
        'Vou cadastrar a caneca. Posso?',
        'Vou cadastrar o boné. Posso?',
        'Pronto, caneca cadastrada.',
      ])
    })

    it('proposta que ela nao leu nao chega depois de outra: um "pode" valeria pela outra', async () => {
      const { owner, companyId } = await newShop()
      modelAnswers(proposeProduct('caneca'), { texto: 'Vou cadastrar a caneca. Posso?' })
      await fake.goDown()
      const lost = await fake.sendText({ from: owner, text: 'cadastra caneca, custo 20, a 49,90' })
      await fake.comeBack()

      modelAnswers(proposeProduct('boné'), { texto: 'Vou cadastrar o boné. Posso?' })
      await fake.sendText({ from: owner, text: 'cadastra boné, custo 20, vende a 49,90' })
      expect((await fake.redeliver(lost.messageId)).status).toBe(200)

      expect(received(owner)).toEqual(['Vou cadastrar o boné. Posso?', FRASE_DE_PEDIDO_PERDIDO])
      expect(await productsOf(companyId)).toEqual([])
    })

    it('lote na queda: so quem ficou sem resposta e atendido na reentrega', async () => {
      const [first, second] = [await newShop(), await newShop()]
      modelAnswers({ texto: 'Tudo certo.' }, { texto: 'Tudo certo.' })

      await fake.goDown()
      const batch = await fake.sendBatch([
        { from: first.owner, text: 'oi' },
        { from: second.owner, text: 'oi' },
      ])
      await fake.comeBack()
      expect(batch.status).toBe(500)

      const statuses = await Promise.all(
        batch.messageIds.map((messageId) => fake.redeliver(messageId)),
      )
      expect(statuses.map(({ status }) => status)).toEqual([200, 200])
      expect(received(first.owner)).toEqual(['Tudo certo.'])
      expect(received(second.owner)).toEqual(['Tudo certo.'])
    })

    it('volta depois de 24 horas: a janela fechou, e a recusa fica no log', async () => {
      const { owner, companyId } = await newShop()
      modelAnswers({ texto: 'Você tem 7 cafés.' })
      await fake.goDown()
      const { messageId } = await fake.sendText({ from: owner, text: 'quanto tenho de café?' })
      await fake.comeBack()

      fake.advanceTime(DAY_MS + MINUTE_MS)
      const redelivered = await fake.redeliver(messageId)
      fake.advanceTime(-(DAY_MS + MINUTE_MS))

      expect(redelivered.status).toBe(200)
      expect(received(owner)).toEqual([])
      expect(await isProcessed([messageId])).toEqual([true])
      expect(logs.join('')).toContain('outside_service_window')
      expect(logs.join('')).toContain(companyId)
    })
  })

  describe('a api reinicia com a Meta fora — NR-442, TRI-006', () => {
    /** Escreve com a Meta fora, reinicia a api, e a Meta volta. */
    async function writeAndRestart(owner: string, ...texts: [string, ...string[]]) {
      await fake.goDown()
      const lost = await fake.sendBatch(texts.map((text) => ({ from: owner, text })))
      expect(lost.status).toBe(500)
      await startApi()
      await fake.comeBack()
      return lost.messageIds
    }
    const redeliverAll = (messageIds: readonly string[]) =>
      Promise.all(messageIds.map((id) => fake.redeliver(id))).then((all) =>
        all.map(({ status }) => status),
      )
    const payloadOf = async (messageId: string) => {
      const [row] = await sql()<{ payload: unknown }[]>`
        SELECT payload FROM webhook_events WHERE provider = 'meta' AND event_id = ${messageId}
      `
      return JSON.stringify(row?.payload)
    }

    it('o "pode" ja gravou: chega so a resposta, uma vez, e outra proposta nao e aceita', async () => {
      const { owner, companyId } = await newShop()
      modelAnswers(proposeProduct('caneca'), { texto: 'Vou cadastrar a caneca. Posso?' })
      await fake.sendText({ from: owner, text: 'cadastra caneca, custo 20, vende a 49,90' })
      await nextSecond()

      modelAnswers(acceptProposal, { texto: 'Pronto, caneca cadastrada.' })
      const [accepted = ''] = await writeAndRestart(owner, 'pode')
      expect(await productsOf(companyId)).toEqual(['caneca'])

      modelAnswers(proposeProduct('boné'), { texto: 'Vou cadastrar o boné. Posso?' })
      await fake.sendText({ from: owner, text: 'cadastra boné, custo 20, vende a 49,90' })

      modelAnswers(acceptProposal, { texto: 'Pronto, boné cadastrado.' })
      const callsBefore = model.chamadas.length
      clockOffsetMs = 30 * MINUTE_MS
      expect(await redeliverAll([accepted, accepted])).toEqual([200, 200])
      expect(await redeliverAll([accepted])).toEqual([200])

      expect(model.chamadas).toHaveLength(callsBefore)
      expect(await productsOf(companyId)).toEqual(['caneca'])
      expect(received(owner)).toEqual([
        'Vou cadastrar a caneca. Posso?',
        'Vou cadastrar o boné. Posso?',
        'Pronto, caneca cadastrada.',
      ])
      expect(await isProcessed([accepted])).toEqual([true])
    })

    it('guarda onde o texto esta, e nunca o texto nem o telefone', async () => {
      const { owner } = await newShop()
      modelAnswers({ texto: 'Você tem 7 cafés.' })
      const [messageId = ''] = await writeAndRestart(owner, 'quanto tenho de café?')

      const payload = await payloadOf(messageId)
      expect(payload).toContain('textId')
      expect(payload).not.toMatch(/caf/iu)
      expect(payload).not.toContain(owner)
      expect(logs.join('')).not.toMatch(/7 caf/iu)
    })

    it('rajada: as mensagens voltam juntas, e a resposta sai uma vez', async () => {
      const { owner } = await newShop()
      modelAnswers({ texto: 'Você tem 7 cafés.' })
      const messageIds = await writeAndRestart(owner, 'quanto tenho', 'de café?')

      expect(await redeliverAll(messageIds)).toEqual([200, 200])
      expect(received(owner)).toEqual(['Você tem 7 cafés.'])
      expect(await isProcessed(messageIds)).toEqual([true, true])
    })

    it('a Meta cai de novo depois do reinicio: continua valendo no reinicio seguinte', async () => {
      const { owner } = await newShop()
      modelAnswers({ texto: 'Você tem 7 cafés.' })
      const [messageId = ''] = await writeAndRestart(owner, 'quanto tenho de café?')
      await fake.goDown()
      expect(await redeliverAll([messageId])).toEqual([500])
      await startApi()
      await fake.comeBack()

      expect(await redeliverAll([messageId])).toEqual([200])
      expect(received(owner)).toEqual(['Você tem 7 cafés.'])
    })

    it('proposta que ela nao leu: chega na volta, e o "pode" escrito depois vale', async () => {
      const { owner, companyId } = await newShop()
      modelAnswers(proposeProduct('caneca'), { texto: 'Vou cadastrar a caneca. Posso?' })
      const lost = await writeAndRestart(owner, 'cadastra caneca, custo 20, a 49,90')
      expect(await redeliverAll(lost)).toEqual([200])
      await nextSecond()

      modelAnswers(acceptProposal, { texto: 'Pronto, caneca cadastrada.' })
      await fake.sendText({ from: owner, text: 'pode' })
      expect(await productsOf(companyId)).toEqual(['caneca'])
      expect(received(owner)).toEqual([
        'Vou cadastrar a caneca. Posso?',
        'Pronto, caneca cadastrada.',
      ])
    })

    it('proposta que ja foi trocada nao e mais oferecida', async () => {
      const { owner, companyId } = await newShop()
      modelAnswers(proposeProduct('caneca'), { texto: 'Vou cadastrar a caneca. Posso?' })
      const lost = await writeAndRestart(owner, 'cadastra caneca, custo 20, a 49,90')

      modelAnswers(proposeProduct('boné'), { texto: 'Vou cadastrar o boné. Posso?' })
      await fake.sendText({ from: owner, text: 'cadastra boné, custo 20, vende a 49,90' })
      expect(await redeliverAll(lost)).toEqual([200])

      expect(received(owner)).toEqual(['Vou cadastrar o boné. Posso?', FRASE_DE_PEDIDO_PERDIDO])
      expect(await productsOf(companyId)).toEqual([])
    })

    it('ela perguntou outra coisa e nunca leu a proposta: fica sabendo que o pedido se perdeu', async () => {
      const { owner, companyId } = await newShop()
      modelAnswers(proposeProduct('caneca'), { texto: 'Vou cadastrar a caneca. Posso?' })
      const lost = await writeAndRestart(owner, 'cadastra caneca, custo 20, a 49,90')

      modelAnswers({ texto: 'Você tem 7 cafés.' })
      await fake.sendText({ from: owner, text: 'quanto tenho de café?' })
      expect(await redeliverAll(lost)).toEqual([200])

      expect(received(owner)).toEqual(['Você tem 7 cafés.', FRASE_DE_PEDIDO_PERDIDO])
      expect(await productsOf(companyId)).toEqual([])
    })

    it.each([
      ['ainda aberta', false],
      ['ja aceita', true],
    ])(
      'proposta mostrada de novo e %s: a velha nao pede para mandar outra vez',
      async (_, isAccepted) => {
        const { owner, companyId } = await newShop()
        modelAnswers(proposeProduct('caneca'), { texto: 'Vou cadastrar a caneca. Posso?' })
        const lost = await writeAndRestart(owner, 'cadastra caneca, custo 20, a 49,90')
        await nextSecond()

        modelAnswers(acceptProposal, { texto: 'Pronto, caneca cadastrada.' })
        await fake.sendText({ from: owner, text: 'ok' })
        expect(await productsOf(companyId)).toEqual([])
        expect(received(owner)).toEqual([expect.stringMatching(/caneca.*\?/iu)])

        if (isAccepted) {
          await nextSecond()
          modelAnswers(acceptProposal, { texto: 'Pronto, caneca cadastrada.' })
          await fake.sendText({ from: owner, text: 'pode' })
          expect(await productsOf(companyId)).toEqual(['caneca'])
        }

        const before = received(owner)
        expect(await redeliverAll(lost)).toEqual([200])
        expect(received(owner)).toEqual(before)
        expect(await isProcessed(lost)).toEqual([true])
      },
    )

    it('conversa ja apagada: a mensagem velha nao vira outra vez, e ela sabe que se perdeu', async () => {
      const { owner, companyId } = await newShop()
      modelAnswers({ texto: 'Você tem 7 cafés.' }, { texto: 'OUTRA RESPOSTA' })
      const lost = await writeAndRestart(owner, 'quanto tenho de café?')
      await sql()`DELETE FROM messages WHERE company_id = ${companyId}`

      clockOffsetMs = 30 * MINUTE_MS
      const callsBefore = model.chamadas.length
      expect(await redeliverAll(lost)).toEqual([200])
      expect(received(owner)).toEqual([FRASE_DE_PEDIDO_PERDIDO])
      expect(model.chamadas).toHaveLength(callsBefore)
      expect(await isProcessed(lost)).toEqual([true])
    })
  })
})
