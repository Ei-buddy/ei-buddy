import { randomInt } from 'node:crypto'
import { request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { modelThatAnswers, type EtapaRoteirizada } from '@na-regua/agent/test-support'
import { agentReplySchema } from '@na-regua/contracts'
import { getClient, migrate } from '@na-regua/db'
import { startFakeMeta, type FakeMeta } from '@na-regua/whatsapp/fake-meta'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerErrorHandler } from '../plugins/error-handler.js'
import { registerSession } from '../plugins/session.js'
import { registerAgentRoutes } from '../routes/agent.js'
import { registerAuthRoutes } from '../routes/auth.js'
import { registerCadastroRoutes } from '../routes/cadastro.js'
import { registerWhatsAppWebhookRoutes } from '../routes/whatsapp-webhook.js'
import { nextSecond } from './next-second.js'

/**
 * O aceite do Buddy quando algo falha no meio — NR-427, TRI-032.
 *
 * O que se confere e sempre o par: o que ela leu e o que ficou no Postgres. O
 * Fake fica no lugar da Meta e o modelo e o dublê; o resto e o de producao.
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
const PAUSE_FACTOR = 0.05

/* O texto fixo do botao, nas duas telas. */
const YES_BUTTON = 'Sim, pode confirmar.'
const TRY_AGAIN = /tent[ae] de novo|mande de novo/i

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

const proposeSale = (quantity: number): EtapaRoteirizada => ({
  tool: 'create_sale',
  args: { items: [{ productId: 'café', quantity }], payments: [{ method: 'pix' }] },
})
const acceptProposal: EtapaRoteirizada = { tool: 'accept_proposal', args: {} }
/* Sem código de rede no texto: com ele, o Mastra espera segundos e tenta de novo. */
const modelDown: EtapaRoteirizada = { erro: 'provedor fora do ar' }

describe.skipIf(!DATABASE_URL)('aceite do Buddy quando algo falha — NR-427', () => {
  /* Fila: o provedor fora do ar continua fora ate o teste dizer outra coisa. */
  let answers: EtapaRoteirizada[] = []
  const model = modelThatAnswers(() => {
    const step = answers[0] ?? { texto: '' }
    if (!('erro' in step)) answers = answers.slice(1)
    return step
  }, 'openai/modelo-de-teste')

  let fake: FakeMeta
  let composition: typeof import('../composition.js')
  let app: FastifyInstance

  const sql = () => getClient(DATABASE_URL!)
  /** A hora gravada: a do teste pode ja ser a do segundo seguinte. */
  const proposalDeliveredAt = async (companyId: string) => {
    const [row] = await sql()<{ delivered_at: string }[]>`
      SELECT payload->>'deliveredAt' AS delivered_at FROM confirmations
      WHERE company_id = ${companyId}
    `
    return new Date(row!.delivered_at)
  }
  /** As quantidades vendidas, na ordem: uma linha por venda gravada. */
  const soldQuantities = async (companyId: string) => {
    const rows = await sql()<{ quantity: string }[]>`
      SELECT i.quantity::text FROM sale_items i JOIN sales s ON s.id = i.sale_id
      WHERE s.company_id = ${companyId} ORDER BY s.number
    `
    return rows.map((row) => Number(row.quantity))
  }

  const modelAnswers = (...steps: EtapaRoteirizada[]) => {
    answers = steps
  }
  const received = (owner: string) =>
    fake.sent
      .filter((message) => message.to === owner)
      .map((message) => (message.text ?? '').replaceAll('\u00a0', ' '))
  const lastReceived = (owner: string) => received(owner).at(-1) ?? ''

  async function newShop() {
    const cnpj = validCnpj(`${String(Date.now()).slice(-8)}${randomInt(1_000, 9_999)}`)
    const phone = `419${randomInt(10_000_000, 99_999_999)}`
    const signup = await app.inject({
      method: 'POST',
      url: '/auth/signup',
      payload: {
        name: 'Dona do Aceite',
        email: `dona-nr427@${cnpj}.local`,
        phone,
        secret: 'senha-de-teste',
        legalName: 'Loja do Aceite LTDA',
        cnpj,
        acceptedLegalTerms: true,
      },
    })
    expect(signup.statusCode).toBe(201)
    const headers = { authorization: `Bearer ${signup.json().token}` }
    const product = await app.inject({
      method: 'POST',
      url: '/produtos',
      headers,
      payload: {
        description: 'café em grãos',
        unitOfMeasure: 'un',
        costPriceCents: 1_000,
        salePriceCents: 2_500,
        stock: 50,
        minStock: 0,
      },
    })
    expect(product.statusCode).toBe(201)
    const [company] = await sql()<{ id: string }[]>`SELECT id FROM companies WHERE cnpj = ${cnpj}`

    /**
     * Uma mensagem pelo app ou pelo site. O botao manda a proposta dele; o texto
     * digitado, a que esta na tela (`null` = nenhuma). Aplicativo antigo nao manda.
     */
    const say = async (text: string, confirmationId?: string, onScreen?: string | null) => {
      const response = await app.inject({
        method: 'POST',
        url: '/agent/messages',
        headers,
        payload: { text, confirmationId, visibleConfirmationId: onScreen },
      })
      expect(response.statusCode).toBe(200)
      const reply = agentReplySchema.parse(response.json())
      return { ...reply, text: reply.text.replaceAll('\u00a0', ' ') }
    }
    /** O site e o app desistem de esperar; o servidor continua o turno. */
    const sayAndGiveUp = async (text: string, confirmationId?: string) => {
      const { port } = app.server.address() as AddressInfo
      const callsBefore = model.chamadas.length
      /* Conexao propria: o `fetch` abre outra ao desistir, e a api espera por ela
         para fechar. */
      const waiting = request(`http://127.0.0.1:${port}/agent/messages`, {
        method: 'POST',
        agent: false,
        headers: { ...headers, 'content-type': 'application/json' },
      })
      waiting.on('error', () => undefined)
      waiting.end(JSON.stringify({ text, confirmationId }))
      await vi.waitFor(() => expect(model.chamadas.length).toBeGreaterThan(callsBefore))
      waiting.destroy()
    }
    return { owner: `55${phone}`, companyId: company!.id, say, sayAndGiveUp }
  }

  beforeAll(async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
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

    app = Fastify({ logger: false })
    registerErrorHandler(app)
    const authDeps = composition.buildAuthDeps()
    registerSession(app, authDeps.sessions)
    registerAuthRoutes(app, authDeps)
    registerCadastroRoutes(app, composition.buildCadastroDeps())
    const agent = await composition.buildAgentDeps({ model: model.modelo })
    registerAgentRoutes(app, agent)
    registerWhatsAppWebhookRoutes(app, {
      ...composition.buildWhatsAppWebhookDeps(agent),
      scheduler: {
        esperar: (ms) => new Promise((resolve) => setTimeout(resolve, ms * PAUSE_FACTOR)),
      },
    })
    await app.listen({ port: 0, host: '127.0.0.1' })
    const { port } = app.server.address() as AddressInfo
    await fake.connectWebhook(
      `http://127.0.0.1:${port}/webhooks/whatsapp`,
      WHATSAPP.WHATSAPP_VERIFY_TOKEN,
    )
  }, 90_000)

  beforeEach(() => modelAnswers())

  afterAll(async () => {
    await app?.close()
    await composition?.shutdown()
    await fake?.stop()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  describe('pelo WhatsApp', () => {
    it('o modelo cai depois de gravar: ela le o que ficou gravado, e o "pode" repetido nao vende de novo', async () => {
      const { owner, companyId } = await newShop()
      modelAnswers(proposeSale(2), { texto: 'Dois cafés no pix. Posso?' })
      await fake.sendText({ from: owner, text: 'vende 2 cafés no pix' })
      await nextSecond()

      modelAnswers(acceptProposal, modelDown)
      await fake.sendText({ from: owner, text: 'pode' })

      expect(await soldQuantities(companyId)).toEqual([2])
      expect(lastReceived(owner)).toMatch(/venda nº 1\b.*R\$ 50,00/)
      expect(lastReceived(owner)).not.toMatch(TRY_AGAIN)

      modelAnswers(acceptProposal, { texto: 'Não há proposta esperando resposta.' })
      await fake.sendText({ from: owner, text: 'pode' })
      expect(lastReceived(owner)).toMatch(/já .*venda nº 1\b/)
      expect(await soldQuantities(companyId)).toEqual([2])
    })

    it('proposta que nao chegou: o "ok" nao grava, mostra a proposta, e so o proximo aceite vale', async () => {
      const { owner, companyId } = await newShop()
      modelAnswers(proposeSale(2), { texto: 'Dois cafés no pix. Posso?' })
      await fake.goDown()
      const lost = await fake.sendText({ from: owner, text: 'vende 2 cafés no pix' })
      await fake.comeBack()
      await nextSecond()

      modelAnswers(acceptProposal, { texto: 'Pronto, venda registrada.' })
      await fake.sendText({ from: owner, text: 'ok' })
      expect(await soldQuantities(companyId)).toEqual([])
      expect(lastReceived(owner)).toMatch(/2x café em grãos a R\$ 25,00.*\?/)

      /* A Meta entrega de novo a mensagem de antes: nada de "mande de novo". */
      const before = received(owner)
      expect((await fake.redeliver(lost.messageId)).status).toBe(200)
      expect(received(owner)).toEqual(before)

      await nextSecond()
      modelAnswers(acceptProposal, { texto: 'Pronto, venda registrada.' })
      await fake.sendText({ from: owner, text: 'pode' })
      expect(await soldQuantities(companyId)).toEqual([2])
      expect(lastReceived(owner)).toBe('Pronto, venda registrada.')
    })

    it('proposta que so chega na reentrega: o aceite escrito depois dela vale', async () => {
      const { owner, companyId } = await newShop()
      modelAnswers(proposeSale(2), { texto: 'Dois cafés no pix. Posso?' })
      await fake.goDown()
      const late = await fake.sendText({ from: owner, text: 'vende 2 cafés no pix' })
      await fake.comeBack()
      await fake.redeliver(late.messageId)
      expect(received(owner)).toEqual(['Dois cafés no pix. Posso?'])
      await nextSecond()

      modelAnswers(acceptProposal, { texto: 'Pronto, venda registrada.' })
      await fake.sendText({ from: owner, text: 'pode' })
      expect(await soldQuantities(companyId)).toEqual([2])
    })

    it('proposta que a Meta recusou nao conta como lida', async () => {
      const { owner, companyId } = await newShop()
      modelAnswers(proposeSale(2), { texto: 'Dois cafés no pix. Posso?' })
      fake.limitSends(0)
      await fake.sendText({ from: owner, text: 'vende 2 cafés no pix' })
      fake.limitSends(undefined)
      await nextSecond()

      modelAnswers(acceptProposal, { texto: 'Pronto, venda registrada.' })
      await fake.sendText({ from: owner, text: 'ok' })
      expect(await soldQuantities(companyId)).toEqual([])
      expect(received(owner)).toEqual([expect.stringMatching(/2x café em grãos/)])
    })

    it('a Meta cai depois de gravar: quem repete o "pode" le o que ja ficou gravado', async () => {
      const { owner, companyId } = await newShop()
      modelAnswers(proposeSale(2), { texto: 'Dois cafés no pix. Posso?' })
      await fake.sendText({ from: owner, text: 'vende 2 cafés no pix' })
      await nextSecond()

      modelAnswers(acceptProposal, { texto: 'Pronto, venda registrada.' })
      await fake.goDown()
      await fake.sendText({ from: owner, text: 'pode' })
      await fake.comeBack()

      modelAnswers(modelDown)
      await fake.sendText({ from: owner, text: 'pode' })
      expect(lastReceived(owner)).toMatch(/já .*venda nº 1\b/)
      expect(await soldQuantities(companyId)).toEqual([2])
    })

    it('modelo lento: o "pode" mandado antes de a proposta sair nao grava', async () => {
      const { owner, companyId } = await newShop()
      let release = () => {}
      const slow = new Promise<void>((resolve) => (release = resolve))
      const callsBefore = model.chamadas.length
      modelAnswers(
        proposeSale(2),
        { texto: 'Dois cafés no pix. Posso?', aguarda: slow },
        acceptProposal,
        { texto: 'Pronto, venda registrada.' },
      )

      const asking = fake.sendText({ from: owner, text: 'vende 2 cafés no pix' })
      await vi.waitFor(() => expect(model.chamadas.length).toBe(callsBefore + 2), 10_000)
      const early = fake.sendText({ from: owner, text: 'pode' })
      await nextSecond()
      release()
      await Promise.all([asking, early])

      expect(await soldQuantities(companyId)).toEqual([])
      expect(received(owner)).toHaveLength(2)
      expect(lastReceived(owner)).toMatch(/2x café em grãos/)

      await nextSecond()
      modelAnswers(acceptProposal, { texto: 'Pronto, venda registrada.' })
      await fake.sendText({ from: owner, text: 'pode' })
      expect(await soldQuantities(companyId)).toEqual([2])
    })

    it('mesmo segundo da entrega: na duvida, nao grava', async () => {
      const { owner, companyId } = await newShop()
      modelAnswers(proposeSale(2), { texto: 'Dois cafés no pix. Posso?' })
      await fake.sendText({ from: owner, text: 'vende 2 cafés no pix' })
      const deliveredAt = await proposalDeliveredAt(companyId)

      modelAnswers(acceptProposal, { texto: 'Pronto, venda registrada.' })
      await nextSecond()
      await fake.sendText({ from: owner, text: 'pode', sentAt: deliveredAt })

      expect(await soldQuantities(companyId)).toEqual([])
      expect(lastReceived(owner)).toMatch(/2x café em grãos/)
    })

    it('carimbo da Meta adiante do nosso relogio: na duvida, nao grava', async () => {
      const { owner, companyId } = await newShop()
      modelAnswers(proposeSale(2), { texto: 'Dois cafés no pix. Posso?' })
      await fake.sendText({ from: owner, text: 'vende 2 cafés no pix' })
      await nextSecond()

      modelAnswers(acceptProposal, { texto: 'Pronto, venda registrada.' })
      await fake.sendText({ from: owner, text: 'pode', sentAt: new Date(Date.now() + 60_000) })

      expect(await soldQuantities(companyId)).toEqual([])
      expect(lastReceived(owner)).toMatch(/2x café em grãos/)
    })
  })

  describe('pelo site e pelo app', () => {
    const proposeTwice = async (say: Awaited<ReturnType<typeof newShop>>['say']) => {
      modelAnswers(proposeSale(1), { texto: 'Um café. Posso?' })
      const first = await say('vende 1 café no pix')
      modelAnswers(proposeSale(3), { texto: 'Três cafés. Posso?' })
      const second = await say('vende 3 cafés no pix')
      expect([first.kind, second.kind]).toEqual(['confirmation', 'confirmation'])
      return { first, second }
    }

    it('o "Sim" da proposta antiga nao grava a nova: explica, e a nova continua aberta', async () => {
      const { companyId, say } = await newShop()
      const { first, second } = await proposeTwice(say)

      modelAnswers(acceptProposal, { texto: 'Pronto, venda registrada.' })
      const callsBefore = model.chamadas.length
      const refused = await say(YES_BUTTON, first.confirmationId)

      expect(await soldQuantities(companyId)).toEqual([])
      expect(model.chamadas).toHaveLength(callsBefore)
      expect(refused).toMatchObject({
        kind: 'confirmation',
        confirmationId: second.confirmationId,
        text: expect.stringMatching(/não está mais aberta[^]*3x café em grãos/),
      })

      const accepted = await say(YES_BUTTON, second.confirmationId)
      expect(accepted.text).toBe('Pronto, venda registrada.')
      expect(await soldQuantities(companyId)).toEqual([3])
    })

    it('app antigo, que nao diz a proposta: com duas na tela, pergunta em vez de gravar', async () => {
      const { companyId, say } = await newShop()
      await proposeTwice(say)

      modelAnswers(acceptProposal, { texto: 'Pronto, venda registrada.' })
      const doubt = await say(YES_BUTTON)
      expect(await soldQuantities(companyId)).toEqual([])
      expect(doubt.kind).toBe('answer')
      expect(doubt.text).toMatch(/3x café em grãos.*escreva: pode gravar/)

      expect((await say('pode gravar')).text).toBe('Pronto, venda registrada.')
      expect(await soldQuantities(companyId)).toEqual([3])
    })

    it('app antigo com uma proposta so continua gravando pelo botao', async () => {
      const { companyId, say } = await newShop()
      modelAnswers(proposeSale(1), { texto: 'Um café. Posso?' })
      await say('vende 1 café no pix')
      modelAnswers(acceptProposal, { texto: 'Pronto, venda registrada.' })
      expect((await say(YES_BUTTON)).text).toBe('Pronto, venda registrada.')
      expect(await soldQuantities(companyId)).toEqual([1])
    })

    it('toque duplo e toque repetido: uma venda, e quem repete le o que ficou gravado', async () => {
      const { companyId, say } = await newShop()
      modelAnswers(proposeSale(1), { texto: 'Um café. Posso?' })
      const { confirmationId } = await say('vende 1 café no pix')

      /* Os dois turnos correm juntos, e o dublê responde pela ordem de chegada. */
      modelAnswers(acceptProposal, acceptProposal, { texto: 'Certo.' }, { texto: 'Certo.' })
      await Promise.all([say(YES_BUTTON, confirmationId), say(YES_BUTTON, confirmationId)])
      expect(await soldQuantities(companyId)).toEqual([1])

      const repeated = await say(YES_BUTTON, confirmationId)
      expect(repeated.kind).toBe('answer')
      expect(repeated.text).toMatch(/já .*venda nº 1\b/)
      expect(await soldQuantities(companyId)).toEqual([1])
    })

    it('o modelo cai depois de gravar: a resposta diz a venda', async () => {
      const { companyId, say } = await newShop()
      modelAnswers(proposeSale(2), { texto: 'Dois cafés. Posso?' })
      const { confirmationId } = await say('vende 2 cafés no pix')
      modelAnswers(acceptProposal, modelDown)
      const reply = await say(YES_BUTTON, confirmationId)

      expect(reply.text).toMatch(/venda nº 1\b.*R\$ 50,00/)
      expect(reply.text).not.toMatch(TRY_AGAIN)
      expect(await soldQuantities(companyId)).toEqual([2])
    })

    /** Outra gravacao segura o estoque: a venda comeca e espera. */
    const holdStock = async (companyId: string) => {
      let release = () => {}
      const released = new Promise<void>((resolve) => (release = resolve))
      let holding = () => {}
      const held = new Promise<void>((resolve) => (holding = resolve))
      const holder = sql().begin(async (tx) => {
        await tx`SELECT 1 FROM products WHERE company_id = ${companyId} FOR UPDATE`
        holding()
        await released
      })
      await held
      return async () => {
        release()
        await holder
      }
    }

    it.each([
      ['no botao', YES_BUTTON],
      ['digitado', 'pode'],
    ])(
      'aceite repetido %s com a gravacao em andamento: nao manda refazer, e grava uma venda',
      async (where, yes) => {
        const { companyId, say, sayAndGiveUp } = await newShop()
        modelAnswers(proposeSale(2), { texto: 'Dois cafés. Posso?' })
        const proposal = await say('vende 2 cafés no pix')
        const confirmationId = where === 'no botao' ? proposal.confirmationId : undefined
        const releaseStock = await holdStock(companyId)

        modelAnswers(acceptProposal, acceptProposal, { texto: 'Certo.' }, { texto: 'Certo.' })
        await sayAndGiveUp(yes, confirmationId)
        await vi.waitFor(async () => {
          const [open] = await sql()`
            SELECT 1 FROM confirmations WHERE company_id = ${companyId} AND resolved_at IS NULL
          `
          expect(open).toBeUndefined()
        })

        const repeated = await say(yes, confirmationId)
        expect(await soldQuantities(companyId)).toEqual([])
        expect(repeated.text).toMatch(/já confirmou este pedido[^]*2x café[^]*Confira antes/)
        expect(repeated.text).not.toMatch(TRY_AGAIN)

        await releaseStock()
        await vi.waitFor(async () => expect(await soldQuantities(companyId)).toEqual([2]))
        expect((await say(yes, confirmationId)).text).toMatch(/já .*venda nº 1\b/)
        expect(await soldQuantities(companyId)).toEqual([2])
      },
    )

    it('pedido digitado que ficou sem resposta: repetir a mensagem e confirmar grava uma venda', async () => {
      const { companyId, say, sayAndGiveUp } = await newShop()
      let wakeUp = () => {}
      const aguarda = new Promise<void>((resolve) => (wakeUp = resolve))
      modelAnswers({ ...proposeSale(2), aguarda }, { texto: 'Dois cafés. Posso?' })
      await sayAndGiveUp('vende 2 cafés no pix')
      wakeUp()
      await vi.waitFor(async () => {
        const [lost] = await sql()`SELECT 1 FROM confirmations WHERE company_id = ${companyId}`
        expect(lost).toBeDefined()
      })

      modelAnswers(proposeSale(2), { texto: 'Dois cafés. Posso?' })
      const proposal = await say('vende 2 cafés no pix')
      expect(await soldQuantities(companyId)).toEqual([])
      modelAnswers(acceptProposal, { texto: 'Pronto, venda registrada.' })
      await say(YES_BUTTON, proposal.confirmationId)
      expect(await soldQuantities(companyId)).toEqual([2])
    })

    it('o pedido demorado termina depois do repetido: o aceite dos dois da uma venda so', async () => {
      const { companyId, say, sayAndGiveUp } = await newShop()
      let wakeUp = () => {}
      const aguarda = new Promise<void>((resolve) => (wakeUp = resolve))
      modelAnswers({ ...proposeSale(2), aguarda }, proposeSale(2), { texto: 'Posso?' })
      await sayAndGiveUp('vende 2 cafés no pix')
      const repeated = await say('vende 2 cafés no pix')

      modelAnswers({ texto: 'Posso?' })
      wakeUp()
      await vi.waitFor(async () => {
        const proposals = await sql()`SELECT 1 FROM confirmations WHERE company_id = ${companyId}`
        expect(proposals).toHaveLength(2)
      })

      const shown = await say(YES_BUTTON, repeated.confirmationId)
      expect(shown).toMatchObject({ kind: 'confirmation', text: expect.stringMatching(/2x café/) })
      expect(await soldQuantities(companyId)).toEqual([])
      modelAnswers(acceptProposal, { texto: 'Pronto, venda registrada.' })
      await say(YES_BUTTON, shown.confirmationId)
      expect(await soldQuantities(companyId)).toEqual([2])
    })

    it('a proposta se perdeu na volta, ou a tela recarregou: o "pode" as cegas nao grava', async () => {
      const { companyId, say } = await newShop()
      modelAnswers(proposeSale(2), { texto: 'Dois cafés. Posso?' })
      const lost = await say('vende 2 cafés no pix', undefined, null)

      modelAnswers(acceptProposal, { texto: 'Pronto, venda registrada.' })
      const shown = await say('pode', undefined, null)
      expect(await soldQuantities(companyId)).toEqual([])
      expect(shown).toMatchObject({
        kind: 'confirmation',
        confirmationId: lost.confirmationId,
        text: expect.stringMatching(/2x café em grãos.*Posso confirmar\?/),
      })

      modelAnswers(acceptProposal, { texto: 'Pronto, venda registrada.' })
      expect((await say('pode', undefined, shown.confirmationId)).text).toBe(
        'Pronto, venda registrada.',
      )
      expect(await soldQuantities(companyId)).toEqual([2])
    })

    it('a tela mostra a proposta antiga e a nova se perdeu: o "pode" nao grava nenhuma', async () => {
      const { companyId, say } = await newShop()
      const { first, second } = await proposeTwice(say)

      modelAnswers(acceptProposal, { texto: 'Pronto, venda registrada.' })
      const shown = await say('pode', undefined, first.confirmationId)
      expect(await soldQuantities(companyId)).toEqual([])
      expect(shown).toMatchObject({
        kind: 'confirmation',
        confirmationId: second.confirmationId,
        text: expect.stringMatching(/3x café em grãos/),
      })
    })

    it('conversa digitada: com a proposta na tela, um "pode" so grava', async () => {
      const { companyId, say } = await newShop()
      modelAnswers(proposeSale(2), { texto: 'Dois cafés. Posso?' })
      const { confirmationId } = await say('vende 2 cafés no pix', undefined, null)

      modelAnswers(acceptProposal, { texto: 'Pronto, venda registrada.' })
      const reply = await say('pode', undefined, confirmationId)
      expect(reply.text).toBe('Pronto, venda registrada.')
      expect(await soldQuantities(companyId)).toEqual([2])
    })

    it('aplicativo antigo, que nao diz o que mostra: um "pode" digitado continua gravando', async () => {
      const { companyId, say } = await newShop()
      modelAnswers(proposeSale(2), { texto: 'Dois cafés. Posso?' })
      await say('vende 2 cafés no pix')
      modelAnswers(acceptProposal, { texto: 'Pronto, venda registrada.' })
      await say('pode')
      expect(await soldQuantities(companyId)).toEqual([2])
    })

    it('dizer que mostra a proposta de outra loja nao grava, nao descreve e nao mexe nela', async () => {
      const [mine, other] = [await newShop(), await newShop()]
      modelAnswers(proposeSale(3), { texto: 'Três cafés. Posso?' })
      const theirs = await other.say('vende 3 cafés no pix', undefined, null)
      modelAnswers(proposeSale(2), { texto: 'Dois cafés. Posso?' })
      const ours = await mine.say('vende 2 cafés no pix', undefined, null)

      modelAnswers(acceptProposal, { texto: 'Pronto, venda registrada.' })
      const reply = await mine.say('pode', undefined, theirs.confirmationId)
      expect(reply.confirmationId).toBe(ours.confirmationId)
      expect(reply.text).not.toMatch(/3x café/)
      expect(await soldQuantities(mine.companyId)).toEqual([])
      expect(await soldQuantities(other.companyId)).toEqual([])

      modelAnswers(acceptProposal, { texto: 'Pronto, venda registrada.' })
      await other.say('pode', undefined, theirs.confirmationId)
      expect(await soldQuantities(other.companyId)).toEqual([3])
    })

    it('a proposta de uma loja nao e respondida, nem descrita, por outra', async () => {
      const [mine, other] = [await newShop(), await newShop()]
      modelAnswers(proposeSale(2), { texto: 'Dois cafés. Posso?' })
      const { confirmationId } = await other.say('vende 2 cafés no pix')

      const reply = await mine.say(YES_BUTTON, confirmationId)
      expect(reply.kind).toBe('answer')
      expect(reply.text).not.toMatch(/café/)
      expect(await soldQuantities(other.companyId)).toEqual([])
      expect(await soldQuantities(mine.companyId)).toEqual([])
    })
  })
})
