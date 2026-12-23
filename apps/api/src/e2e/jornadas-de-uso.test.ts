import { randomInt, randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { roteiroDoModelo } from '@na-regua/agent/test-support'
import { createInvoiceStore, getClient, migrate } from '@na-regua/db'
import type { UsageEvents } from '@na-regua/usage-events'
import {
  FAKE_PROJECT_KEY,
  startFakePostHog,
  type FakePostHog,
} from '@na-regua/usage-events/test-support'
import { startFakeMeta, type FakeMeta } from '@na-regua/whatsapp/fake-meta'
import { Queue } from 'bullmq'
import Fastify, { type FastifyInstance } from 'fastify'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { registerErrorHandler } from '../plugins/error-handler.js'
import { registerRateLimit } from '../plugins/rate-limit.js'
import { registerSession } from '../plugins/session.js'
import { registerAuthRoutes } from '../routes/auth.js'
import { registerCadastroRoutes } from '../routes/cadastro.js'
import { registerCobrancasRoutes } from '../routes/cobrancas.js'
import { registerContasRoutes } from '../routes/contas.js'
import { registerEmissaoRoutes } from '../routes/fiscal.js'
import { registerNfseRoutes } from '../routes/nfse.js'
import { registerSaleRoutes } from '../routes/sales.js'
import { registerUsageEventRoutes } from '../routes/usage-events.js'
import { registerWhatsAppWebhookRoutes } from '../routes/whatsapp-webhook.js'
import { nextSecond } from './next-second.js'

/**
 * As cinco jornadas da spec 014, da rota ao PostHog — FR-029, NR-413.
 *
 * Cada passo e feito DUAS vezes sempre que a vida real o repete: clique duplo, PDV
 * reenviando, webhook repetido. Banco, Redis, agente e SDK sao os de verdade; so o
 * PostHog, a Meta e o modelo sao nossos. O desfecho da NFC-e nasce no worker, e
 * esta em `apps/worker/src/usage-events.test.ts`.
 *
 * O que a tela manda chega aqui como o site manda: pela rota de eventos.
 */

const DATABASE_URL = process.env.DATABASE_URL
const REDIS_URL = process.env.REDIS_URL
const MIGRATION_URL = process.env.DATABASE_MIGRATION_URL ?? DATABASE_URL

const WHATSAPP = {
  WHATSAPP_PROVIDER: 'meta',
  WHATSAPP_PHONE_NUMBER_ID: '123456789',
  WHATSAPP_API_TOKEN: 'token-de-teste',
  WHATSAPP_WEBHOOK_SECRET: 'app-secret-de-teste',
  WHATSAPP_VERIFY_TOKEN: 'verify-de-teste',
}

/** O papel do banco da suite e superusuario e ignora a RLS: `GET /empresa` traria a loja errada. */
const APP_ROLE = 'naregua_usage_test'

/* Conexao a parte: `getClient` guarda a primeira que abre, e a api herdaria a do superusuario.
   Os dois papeis prontos nao escapam da RLS, e dispensam o `GRANT` tabela por tabela, que
   falha quando outro arquivo de teste faz o mesmo ao mesmo tempo. */
async function grantAppRole(): Promise<string> {
  const admin = new Client({ connectionString: DATABASE_URL })
  await admin.connect()
  await admin.query(`
    DO $$ BEGIN
      CREATE ROLE ${APP_ROLE} LOGIN PASSWORD '${APP_ROLE}';
    EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
    END $$;
    GRANT pg_read_all_data, pg_write_all_data TO ${APP_ROLE};
  `)
  await admin.end()
  const url = new URL(DATABASE_URL!)
  url.username = APP_ROLE
  url.password = APP_ROLE
  return url.toString()
}

type Composition = typeof import('../composition.js')

const mod11 = (numbers: number[], weights: number[]): number => {
  const rest = numbers.reduce((sum, n, i) => sum + n * weights[i]!, 0) % 11
  return rest < 2 ? 0 : 11 - rest
}

function validCnpj(): string {
  const base = [...`${randomInt(10_000_000, 99_999_999)}0001`].map(Number)
  base.push(mod11(base, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]))
  base.push(mod11(base, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]))
  return base.join('')
}

const ADDRESS = {
  zipCode: '80010000',
  street: 'Rua da Discricao',
  number: '100',
  district: 'Centro',
  city: 'Curitiba',
  state: 'PR',
}

const cnpj = validCnpj()
const OWNER = {
  name: 'Dona Reservada',
  email: `dona-${cnpj}@loja.local`,
  phone: `419${randomInt(10_000_000, 99_999_999)}`,
}
const CUSTOMER = {
  name: 'Joana Compradora',
  phone: `418${randomInt(10_000_000, 99_999_999)}`,
  document: '52998224725',
}
const PRODUCT = {
  description: 'café em grãos',
  unitOfMeasure: 'un',
  costPriceCents: 1_237,
  salePriceCents: 2_513,
  stock: 50,
  minStock: 0,
  ncm: '09011110',
  cfop: '5102',
  taxSituationCode: '102',
}

describe.skipIf(!DATABASE_URL || !REDIS_URL)('as cinco jornadas medidas — NR-413', () => {
  let composition: Composition
  let posthog: FakePostHog
  let meta: FakeMeta
  let token: string
  let companyId: string
  let productId: string
  let customerId: string

  const sale = { tool: 'create_sale', args: {} as Record<string, unknown> }
  const model = roteiroDoModelo([
    sale,
    { texto: 'Uma venda de café no pix. Posso?' },
    { tool: 'accept_proposal', args: {} },
    { texto: 'Pronto, venda registrada.' },
    sale,
    { texto: 'Outra venda de café no pix. Posso?' },
    { tool: 'cancel_proposal', args: {} },
    { texto: 'Tudo bem, não gravei.' },
  ])

  async function start(from: Composition): Promise<{ app: FastifyInstance; usage: UsageEvents }> {
    const usage = await from.buildUsageEvents(() => {})
    const app = Fastify({ logger: false })
    registerErrorHandler(app)
    await registerRateLimit(app)
    const authDeps = from.buildAuthDeps()
    registerSession(app, authDeps.sessions)
    registerAuthRoutes(app, authDeps)
    registerCadastroRoutes(app, from.buildCadastroDeps())
    registerSaleRoutes(app, from.buildSaleDeps())
    registerContasRoutes(app, from.buildContasDeps())
    registerCobrancasRoutes(app, from.buildCobrancasDeps())
    registerEmissaoRoutes(app, from.buildEmissaoDeps())
    registerNfseRoutes(app, from.buildNfseDeps())
    registerUsageEventRoutes(app, from.buildUsageEventsDeps(usage))
    const agent = await from.buildAgentDeps({ model: model.modelo })
    registerWhatsAppWebhookRoutes(app, from.buildWhatsAppWebhookDeps(agent))
    return { app, usage }
  }

  /** Sobe a api, usa, encerra: devolve o que chegou ao PostHog nesse meio. */
  async function received(use: (app: FastifyInstance) => Promise<void>) {
    const already = posthog.events.length
    const { app, usage } = await start(composition)
    try {
      await use(app)
    } finally {
      await app.close()
      await usage.close(5_000)
    }
    return posthog.events.slice(already)
  }

  /* Cada evento do servidor sai depois de uma leitura ao banco: a ordem de chegada
     entre dois quase juntos nao e garantida, e quem ordena e a hora de cada um. */
  const namesOf = (events: FakePostHog['events']) => events.map(({ event }) => event).sort()

  async function call(
    app: FastifyInstance,
    method: 'POST' | 'PUT' | 'GET',
    url: string,
    payload?: object,
    headers: Record<string, string> = {},
  ) {
    const response = await app.inject({
      method,
      url,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
      ...(payload === undefined ? {} : { payload }),
    })
    expect(response.statusCode, `${method} ${url}: ${response.body}`).toBeLessThan(300)
    return response.body === '' ? undefined : response.json()
  }

  /** O lote que o site manda. */
  const fromScreen = (app: FastifyInstance, screen: string, ...names: string[]) =>
    call(app, 'POST', '/usage-events', {
      events: names.map((name) => ({ name, platform: 'web', screen })),
    })

  const sell = (app: FastifyInstance, key: string) =>
    call(
      app,
      'POST',
      '/sales',
      {
        items: [{ productId, quantity: 1, unitPriceCents: PRODUCT.salePriceCents }],
        payments: [{ method: 'pix', amountCents: PRODUCT.salePriceCents }],
      },
      { 'idempotency-key': key },
    )

  beforeAll(async () => {
    posthog = await startFakePostHog()
    meta = await startFakeMeta({
      phoneNumberId: WHATSAPP.WHATSAPP_PHONE_NUMBER_ID,
      apiToken: WHATSAPP.WHATSAPP_API_TOKEN,
      appSecret: WHATSAPP.WHATSAPP_WEBHOOK_SECRET,
    })
    vi.stubEnv('API_URL', process.env.API_URL ?? 'http://localhost:3333')
    vi.stubEnv('JWT_SECRET', process.env.JWT_SECRET ?? 'segredo-que-o-e2e-nao-usa')
    vi.stubEnv('OPENAI_API_KEY', '')
    vi.stubEnv('FISCAL_PROVIDER', 'fake')
    vi.stubEnv('FISCAL_AMBIENTE', 'homologacao')
    vi.stubEnv('SENTRY_ENVIRONMENT', '')
    vi.stubEnv('USAGE_EVENTS_ENABLED', 'true')
    vi.stubEnv('POSTHOG_PROJECT_KEY', FAKE_PROJECT_KEY)
    vi.stubEnv('POSTHOG_HOST', posthog.host)
    vi.stubEnv('WHATSAPP_API_BASE_URL', meta.url)
    for (const [name, value] of Object.entries(WHATSAPP)) vi.stubEnv(name, value)
    await migrate(MIGRATION_URL!)
    vi.stubEnv('DATABASE_URL', await grantAppRole())
    composition = await import('../composition.js')
  }, 90_000)

  afterAll(async () => {
    await composition?.shutdown()
    await meta?.stop()
    await posthog?.stop()
    vi.unstubAllEnvs()
  })

  it('da conta criada ao primeiro produto', async () => {
    const events = await received(async (app) => {
      const signup = {
        ...OWNER,
        secret: 'senha-de-teste',
        legalName: 'Loja Reservada LTDA',
        cnpj,
        acceptedLegalTerms: true,
      }
      await app.inject({
        method: 'POST',
        url: '/usage-events/anonymous',
        payload: { name: 'signup_started', platform: 'web', screen: '/criar-conta' },
      })
      token = (await call(app, 'POST', '/auth/signup', signup)).token
      const again = await app.inject({ method: 'POST', url: '/auth/signup', payload: signup })
      expect(again.statusCode).toBeGreaterThanOrEqual(400)

      companyId = (await call(app, 'GET', '/empresa')).id
      await call(app, 'PUT', '/empresa', { address: ADDRESS })
      await call(app, 'PUT', '/empresa', { address: ADDRESS })
      productId = (await call(app, 'POST', '/produtos', PRODUCT)).id
      await fromScreen(app, '/app', 'tutorial_skipped')
    })

    expect(namesOf(events)).toEqual([
      'company_completed',
      'product_created',
      'signup_completed',
      'signup_started',
      'tutorial_skipped',
    ])
    const ofTheStore = events.filter(({ event }) => event !== 'signup_started')
    expect(new Set(ofTheStore.map(({ distinct_id }) => distinct_id))).toEqual(new Set([companyId]))
  }, 60_000)

  it('a venda do balcao conta uma vez, mesmo reenviada; a abandonada diz onde parou', async () => {
    const screen = '/app/vendas/nova'
    const events = await received(async (app) => {
      await fromScreen(app, screen, 'sale_started', 'sale_item_added', 'sale_payment_chosen')
      const key = randomUUID()
      /* Dos dois cliques ao mesmo tempo um pode perder a corrida e responder erro. O que
         importa aqui: ha uma venda so, e ela conta uma vez. */
      const attempts = await Promise.allSettled([sell(app, key), sell(app, key)])
      const [registered] = attempts.filter((attempt) => attempt.status === 'fulfilled')
      const again = await sell(app, key)
      expect(again.sale.id).toBe(registered?.value.sale.id)
    })
    expect(namesOf(events)).toEqual([
      'sale_completed',
      'sale_item_added',
      'sale_payment_chosen',
      'sale_started',
    ])

    const abandoned = await received(async (app) => {
      await call(app, 'POST', '/usage-events', {
        events: [
          { name: 'sale_started', platform: 'web', screen, ageMs: 9_000 },
          { name: 'sale_item_added', platform: 'web', screen, ageMs: 4_000 },
          { name: 'sale_abandoned', platform: 'web', screen, ageMs: 0 },
        ],
      })
    })
    const sequence = abandoned
      .toSorted((a, b) => a.timestamp.localeCompare(b.timestamp))
      .map(({ event, distinct_id }) => [event, distinct_id])
    expect(sequence).toEqual([
      ['sale_started', companyId],
      ['sale_item_added', companyId],
      ['sale_abandoned', companyId],
    ])
  }, 60_000)

  it('a cobranca iniciada e enviada; o segundo toque e a mesma', async () => {
    const events = await received(async (app) => {
      customerId = (await call(app, 'POST', '/clientes', { ...CUSTOMER, address: ADDRESS })).id
      const consent = `/clientes/${customerId}/consentimento-whatsapp`
      await call(app, 'PUT', consent, { decision: 'opt_in' })
      const receivable = await call(app, 'POST', '/contas-a-receber', {
        description: 'Fiado reservado',
        amountCents: 7_919,
        dueDate: '2027-03-10',
        customerId,
      })
      await fromScreen(app, '/app/clientes/:id', 'charge_started')
      const charge = () =>
        call(app, 'POST', `/clientes/${customerId}/cobrancas`, { receivableIds: [receivable.id] })
      await Promise.all([charge(), charge()])
      await charge()
    })
    expect(namesOf(events)).toEqual(['charge_sent', 'charge_started'])
  }, 60_000)

  it('a nota pedida, e a recusada que e corrigida, sem contar o clique repetido', async () => {
    const requested = await received(async (app) => {
      const { sale: sold } = await sell(app, randomUUID())
      const ask = () => call(app, 'POST', `/vendas/${sold.id}/nota`)
      await Promise.all([ask(), ask()])
      await ask()

      /* O que o worker faz quando a SEFAZ recusa. A contagem dele e testada la. */
      await createInvoiceStore(getClient(process.env.DATABASE_URL), 'homologacao').save({
        companyId,
        saleId: sold.id,
        resultado: { status: 'rejected', rejection: { code: '725', message: 'CFOP invalido.' } },
      })
      const queue = new Queue('invoice-issue', { connection: { url: REDIS_URL! } })
      await queue.remove(`${companyId}-${sold.id}-homologacao`)
      await queue.close()
      await ask()
    })
    expect(namesOf(requested)).toEqual(['invoice_corrected', 'invoice_requested', 'sale_completed'])
  }, 60_000)

  it('o Buddy aberto, uma proposta aceita e outra recusada, pelo WhatsApp', async () => {
    const owner = `55${OWNER.phone}`
    sale.args = {
      customerId: 'Joana',
      items: [{ productId: 'café', quantity: 1 }],
      payments: [{ method: 'pix' }],
    }
    const events = await received(async (app) => {
      await fromScreen(app, '/app/assistente-ia', 'buddy_opened')
      await app.listen({ port: 0, host: '127.0.0.1' })
      const { port } = app.server.address() as AddressInfo
      const webhook = `http://127.0.0.1:${port}/webhooks/whatsapp`
      await meta.connectWebhook(webhook, WHATSAPP.WHATSAPP_VERIFY_TOKEN)

      await meta.sendText({ from: owner, text: 'vende um café pra Joana no pix' })
      await meta.waitForMessages(owner, 1, 15_000)
      await nextSecond()
      const yes = await meta.sendText({ from: owner, text: 'pode' })
      await meta.redeliver(yes.messageId)
      const [, answer] = await meta.waitForMessages(owner, 2, 15_000)
      expect(answer?.text).toBe('Pronto, venda registrada.')
      await meta.redeliver(yes.messageId)

      await meta.sendText({ from: owner, text: 'vende outro café pra Joana no pix' })
      await meta.waitForMessages(owner, 3, 15_000)
      await meta.sendText({ from: owner, text: 'não quero mais' })
      await meta.waitForMessages(owner, 4, 15_000)
    })
    expect(namesOf(events)).toEqual([
      'buddy_opened',
      'proposal_accepted',
      'proposal_declined',
      'sale_completed',
    ])
  }, 90_000)

  it('o erro visto e o chamado aberto', async () => {
    const events = await received(async (app) => {
      await fromScreen(app, '/app/clientes', 'error_screen_viewed', 'error_ticket_opened')
    })
    expect(namesOf(events)).toEqual(['error_screen_viewed', 'error_ticket_opened'])
  }, 60_000)

  it('nada do que saiu pela rede diz quem, o que ou quanto', () => {
    const everything = posthog.requests.join('\n')
    expect(everything).toContain('sale_completed')
    const personal = [
      ...Object.values(OWNER),
      ...Object.values(CUSTOMER),
      ...Object.values(ADDRESS).filter((value) => value.length > 3),
      PRODUCT.description,
      cnpj,
      'Reservad',
      'reservado',
      'Joana',
      '2513',
      '25,13',
      '7919',
      '79,19',
      token,
    ]
    for (const value of personal) expect(posthog.sentText()).not.toContain(value)
    /* Os ids do cliente e do produto sao uuid: contra o texto inteiro. */
    for (const id of [customerId, productId]) expect(everything).not.toContain(id)

    const properties = new Set(posthog.events.flatMap((event) => Object.keys(event.properties)))
    expect([...properties].sort()).toEqual(['$geoip_disable', 'platform', 'screen', 'user_id'])
  })

  it.each([
    ['travado', 'hang' as const],
    ['fora do ar', undefined],
  ])(
    'com o PostHog %s a venda fecha no mesmo tempo',
    async (_state, answer) => {
      const broken = await startFakePostHog(answer === undefined ? {} : { answer })
      if (answer === undefined) await broken.stop()
      vi.stubEnv('POSTHOG_HOST', broken.host)
      vi.resetModules()
      const isolated = await import('../composition.js')
      const { app, usage } = await start(isolated)
      expect(usage.offReason).toBeUndefined()

      await sell(app, randomUUID())
      const startedAt = performance.now()
      for (let i = 0; i < 5; i += 1) await sell(app, randomUUID())
      /* O pedido ao PostHog espera ate 5 s: se a venda esperasse uma vez so, passava. */
      expect(performance.now() - startedAt).toBeLessThan(4_000)

      await app.close()
      const closingAt = performance.now()
      await usage.close(500)
      expect(performance.now() - closingAt).toBeLessThan(3_000)
      await isolated.shutdown()
      if (answer !== undefined) await broken.stop()
    },
    90_000,
  )
})
