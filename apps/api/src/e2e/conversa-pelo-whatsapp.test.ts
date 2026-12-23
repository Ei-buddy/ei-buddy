import { randomInt } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { roteiroDoModelo } from '@na-regua/agent/test-support'
import { getClient, migrate } from '@na-regua/db'
import { startFakeMeta, type FakeMeta } from '@na-regua/whatsapp/fake-meta'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { registerErrorHandler } from '../plugins/error-handler.js'
import { registerRateLimit } from '../plugins/rate-limit.js'
import { registerSession } from '../plugins/session.js'
import { registerAuthRoutes } from '../routes/auth.js'
import { registerCadastroRoutes } from '../routes/cadastro.js'
import { registerWhatsAppWebhookRoutes } from '../routes/whatsapp-webhook.js'
import { nextSecond } from './next-second.js'

/**
 * A lojista conversa com o Buddy pelo WhatsApp, sem a Meta — NR-418, spec 015 US1.
 *
 * O Fake fica no lugar da Meta e o modelo e o dublê. O resto e o de producao:
 * webhook assinado por HTTP, composicao, agente, casos de uso, Postgres e o
 * adapter que envia. A pausa de 3 s da rajada tambem e a de verdade.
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

describe.skipIf(!DATABASE_URL)('conversa pelo WhatsApp, de ponta a ponta — NR-418', () => {
  /* Quatro digitos sorteados: o relogio sozinho repetiria entre execucoes. */
  const cnpj = validCnpj(`${String(Date.now()).slice(-8)}${randomInt(1_000, 9_999)}`)
  const phone = `419${randomInt(10_000_000, 99_999_999)}`
  const owner = `55${phone}`

  const model = roteiroDoModelo([
    { tool: 'check_stock', args: { query: 'café' } },
    { texto: 'Você tem 7 cafés em grãos no estoque.' },
    {
      tool: 'create_product',
      args: {
        description: 'camiseta m',
        unitOfMeasure: 'un',
        costPriceCents: 2_000,
        salePriceCents: 4_990,
        stock: 0,
        minStock: 0,
      },
    },
    { texto: 'Vou cadastrar a camiseta m por R$ 49,90. Posso?' },
    { tool: 'accept_proposal', args: {} },
    { texto: 'Pronto, camiseta m cadastrada.' },
  ])

  let fake: FakeMeta
  let composition: typeof import('../composition.js')
  let app: FastifyInstance
  let companyId: string

  const sql = () => getClient(DATABASE_URL!)
  /* O papel do banco local e superusuario e ignora RLS: o filtro e explicito. */
  const findProducts = (description: string) => sql()<{ id: string }[]>`
    SELECT id FROM products
    WHERE company_id = ${companyId} AND description = ${description}
  `
  const findEvents = (messageId: string) => sql()<{ processed_at: Date | null }[]>`
    SELECT processed_at FROM webhook_events WHERE provider = 'meta' AND event_id = ${messageId}
  `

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

    app = Fastify({ logger: false })
    registerErrorHandler(app)
    await registerRateLimit(app)
    const authDeps = composition.buildAuthDeps()
    registerSession(app, authDeps.sessions)
    registerAuthRoutes(app, authDeps)
    registerCadastroRoutes(app, composition.buildCadastroDeps())
    const agent = await composition.buildAgentDeps({ model: model.modelo })
    registerWhatsAppWebhookRoutes(app, composition.buildWhatsAppWebhookDeps(agent))
    await app.listen({ port: 0, host: '127.0.0.1' })

    const { port } = app.server.address() as AddressInfo
    await fake.connectWebhook(
      `http://127.0.0.1:${port}/webhooks/whatsapp`,
      WHATSAPP.WHATSAPP_VERIFY_TOKEN,
    )

    const signup = await app.inject({
      method: 'POST',
      url: '/auth/signup',
      payload: {
        name: 'Dona da Conversa',
        email: `dona-nr318@${cnpj}.local`,
        phone,
        secret: 'senha-de-teste',
        legalName: 'Loja da Conversa LTDA',
        cnpj,
        acceptedLegalTerms: true,
      },
    })
    expect(signup.statusCode).toBe(201)
    const [company] = await sql()<{ id: string }[]>`SELECT id FROM companies WHERE cnpj = ${cnpj}`
    companyId = company!.id

    const product = await app.inject({
      method: 'POST',
      url: '/produtos',
      headers: { authorization: `Bearer ${signup.json().token}` },
      payload: {
        description: 'café em grãos',
        unitOfMeasure: 'un',
        costPriceCents: 1_000,
        salePriceCents: 2_500,
        stock: 7,
        minStock: 0,
      },
    })
    expect(product.statusCode).toBe(201)
  }, 90_000)

  afterAll(async () => {
    await app?.close()
    await composition?.shutdown()
    await fake?.stop()
    vi.unstubAllEnvs()
  })

  it('assinatura invalida e recusada, e nada acontece', async () => {
    const forged = await fake.sendText(
      { from: owner, text: 'quanto tenho de café?' },
      { appSecret: 'segredo-de-quem-forja' },
    )

    expect(forged.status).toBe(401)
    expect(await findEvents(forged.messageId)).toEqual([])
    expect(model.chamadas).toHaveLength(0)
    expect(fake.sent).toEqual([])
    expect(fake.presence).toEqual([])
  })

  it('a lojista pergunta do estoque e le a resposta no WhatsApp', async () => {
    const question = await fake.sendText({ from: owner, text: 'quanto tenho de café?' })

    expect(question.status).toBe(200)
    const replies = await fake.waitForMessages(owner, 1)
    expect(replies.map((reply) => reply.text)).toEqual(['Você tem 7 cafés em grãos no estoque.'])

    /* A resposta do dublê e escrita antes; o que prova o banco no caminho e o
       saldo ter chegado ao modelo. */
    expect(JSON.stringify(model.chamadas[1]?.prompt)).toContain('"quantidade":"7 un."')
    expect(fake.presence).toEqual([
      { messageId: question.messageId, kind: 'read' },
      { messageId: question.messageId, kind: 'typing' },
    ])
    const [event] = await findEvents(question.messageId)
    expect(event?.processed_at).toBeInstanceOf(Date)
  })

  it('o que ela aceita na conversa fica gravado, e so depois do aceite', async () => {
    await fake.sendText({ from: owner, text: 'cadastra camiseta M, custo 20, vende a 49,90' })
    const [, proposal] = await fake.waitForMessages(owner, 2)
    expect(proposal?.text).toContain('Posso?')
    expect(await findProducts('camiseta m')).toEqual([])

    await nextSecond()
    await fake.sendText({ from: owner, text: 'pode' })
    const [, , confirmation] = await fake.waitForMessages(owner, 3)
    expect(confirmation?.text).toBe('Pronto, camiseta m cadastrada.')
    expect(await findProducts('camiseta m')).toHaveLength(1)
  })
})
