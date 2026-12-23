import { randomUUID } from 'node:crypto'
import {
  confirmDelivery,
  createAgentRuntime,
  InMemoryConfirmations,
  processMessage,
} from '@na-regua/agent'
import { cliente, criarLojaDeTeste, produto, roteiroDoModelo } from '@na-regua/agent/test-support'
import {
  createErrorReporter,
  createTeamAlerts,
  withTeamAlerts,
  type TeamAlertsConfig,
} from '@na-regua/observability/node'
import {
  createCapturingTransport,
  createFakeDiscord,
  FAKE_DSN,
  FAKE_WEBHOOK_TOKEN,
  type FakeDiscord,
} from '@na-regua/observability/test-support'
import Fastify, { type FastifyInstance } from 'fastify'
import { Redis } from 'ioredis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerAgentRoutes } from '../routes/agent.js'
import { criarTaxaDeErros, MINIMO_DE_PEDIDOS } from '../sinais.js'
import { registerErrorHandler } from './error-handler.js'
import { registerErrorRate } from './error-rate.js'
import { registerErrorReporting, reportToolFailure } from './error-reporting.js'

/**
 * Do pedido HTTP ate o canal do time — spec 014, NR-405. A api, o Buddy e o
 * Redis sao os de verdade; o Discord e um servidor HTTP nesta maquina.
 */

const REDIS_URL = process.env.REDIS_URL
const COMPANY_ID = randomUUID()
const USER_ID = randomUUID()
/** Inventados. */
const PERSONAL = 'Maria Souza, 529.982.247-25, 11987654321, maria@exemplo.com.br deve R$ 1.234,56'
const ANY_PERSONAL = /maria|souza|529\.?982|98765|exemplo\.com|1\.?234[,.]56/i

let discord: FakeDiscord
let logs: string[]
const cleanups: (() => Promise<unknown> | unknown)[] = []

beforeEach(async () => {
  discord = await createFakeDiscord()
  logs = []
})
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  await discord.close()
  vi.restoreAllMocks()
})

/** A mesma conexao da api, com nome de chave proprio por teste. */
function connect(url: string, prefix = `teste-alerta-${randomUUID()}:`): Redis {
  const redis = new Redis(url, {
    maxRetriesPerRequest: 1,
    lazyConnect: true,
    retryStrategy: () => null,
    keyPrefix: prefix,
  })
  redis.on('error', () => undefined)
  cleanups.push(() => redis.disconnect())
  return redis
}

function databaseError(): Error {
  return Object.assign(new Error(PERSONAL), {
    code: '23514',
    detail: `Failing row contains (${PERSONAL}).`,
    table_name: 'sales',
  })
}

async function buildApi(store: TeamAlertsConfig['store']) {
  const sentry = createCapturingTransport()
  const alerts = createTeamAlerts({
    service: 'api',
    environment: 'staging',
    release: undefined,
    webhookUrl: discord.webhookUrl,
    webUrl: 'https://eibuddy.example.com',
    store,
    log: (level, message, fields) => logs.push(JSON.stringify({ level, message, ...fields })),
  })
  const { reporter } = withTeamAlerts(
    await createErrorReporter({
      service: 'api',
      dsn: FAKE_DSN,
      environment: 'staging',
      release: undefined,
      transport: sentry.transport,
    }),
    alerts,
  )
  const app: FastifyInstance = Fastify({ logger: false, genReqId: () => randomUUID() })
  cleanups.push(() => app.close())
  registerErrorReporting(app, reporter)
  registerErrorHandler(app)
  registerErrorRate(app, criarTaxaDeErros(), alerts.highErrorRate)
  app.addHook('onRequest', async (request) => {
    request.principal = {
      companyId: COMPANY_ID,
      userId: USER_ID,
      role: 'owner',
    } as NonNullable<typeof request.principal>
  })
  app.post('/sales', async () => {
    throw databaseError()
  })
  app.get('/clientes', async () => ({ ok: true }))
  return { app, reporter, sentry, alerts }
}

const sell = (app: FastifyInstance) =>
  app.inject({ method: 'POST', url: '/sales', payload: { note: PERSONAL } })

describe.skipIf(!REDIS_URL)('venda que falha, com o Redis de verdade', () => {
  it('avisa na primeira vez, com os ids da resposta e nenhum dado pessoal', async () => {
    const { app, reporter } = await buildApi(connect(REDIS_URL!))
    const response = await sell(app)
    await reporter.flush(5_000)

    expect(response.statusCode).toBe(500)
    expect(discord.texts()).toHaveLength(1)
    const [text] = discord.texts()
    expect(text).toContain('**Falha ao registrar uma venda** (homologação, api)')
    expect(text).toContain(`Loja: \`${COMPANY_ID}\``)
    expect(text).toContain(`Requisição: \`${response.json<{ requestId: string }>().requestId}\``)
    expect(discord.requests.map(({ body }) => body).join('')).not.toMatch(ANY_PERSONAL)
  })

  it('cem falhas em duas apis, e mais uma depois de reiniciar: um aviso', async () => {
    const prefix = `teste-alerta-${randomUUID()}:`
    const [first, second] = await Promise.all([
      buildApi(connect(REDIS_URL!, prefix)),
      buildApi(connect(REDIS_URL!, prefix)),
    ])
    await Promise.all(Array.from({ length: 50 }, () => [sell(first.app), sell(second.app)]).flat())
    await Promise.all([first.reporter.flush(5_000), second.reporter.flush(5_000)])

    const restarted = await buildApi(connect(REDIS_URL!, prefix))
    await sell(restarted.app)
    await restarted.reporter.flush(5_000)

    expect(discord.texts().filter((text) => text.includes('registrar uma venda'))).toHaveLength(1)
    const probe = connect(REDIS_URL!, '')
    const [key] = await probe.keys(`${prefix}team-alert:*`)
    expect(await probe.pttl(key!)).toBeGreaterThan(55 * 60_000)
    expect(await probe.pttl(key!)).toBeLessThanOrEqual(60 * 60_000)
  })
})

describe('sem o Redis', () => {
  it('avisa do mesmo jeito, uma vez, e a resposta nao espera', async () => {
    /* Porta 1: ninguem escuta. */
    const { app, reporter } = await buildApi(connect('redis://127.0.0.1:1'))
    const start = performance.now()
    const responses = [await sell(app), await sell(app)]
    expect(performance.now() - start).toBeLessThan(1_000)
    await reporter.flush(5_000)

    expect(responses.map(({ statusCode }) => statusCode)).toEqual([500, 500])
    expect(discord.texts()).toHaveLength(1)
  })
})

describe('Discord fora do ar', () => {
  it.each([['pendurado', 'hangs'] as const, ['recusando', { status: 500 }] as const])(
    '%s: a loja recebe a mesma resposta, e o log nao tem o endereco',
    async (_name, answer) => {
      discord.answerWith(answer)
      const { app, sentry, reporter } = await buildApi(undefined)
      const start = performance.now()
      const response = await sell(app)

      expect(performance.now() - start).toBeLessThan(1_000)
      expect(response.statusCode).toBe(500)
      expect(response.json()).toMatchObject({
        error: { message: 'Algo deu errado do nosso lado. Tente de novo em instantes.' },
      })
      await reporter.flush(100)
      /* O Sentry nao espera o Discord. */
      expect(sentry.events()).toHaveLength(1)
      expect(logs.join('')).not.toContain(FAKE_WEBHOOK_TOKEN)
    },
  )
})

describe('venda pelo Buddy', () => {
  const PROPOSAL = {
    tool: 'create_sale',
    args: {
      customerId: 'Maria',
      items: [{ productId: 'café', quantity: 1 }],
      payments: [{ method: 'pix' }],
    },
  }

  it.each(['app', 'whatsapp'] as const)(
    'a gravacao que quebra (%s) avisa e chega ao Sentry, e o turno termina como falha',
    async (channel) => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined)
      const { app, reporter, sentry } = await buildApi(undefined)
      const outcomes: string[] = []
      const { modelo } = roteiroDoModelo([
        PROPOSAL,
        { texto: 'Uma venda no pix. Posso confirmar?' },
        { tool: 'accept_proposal' },
        { texto: 'Não consegui agora. Tenta de novo em instantes?' },
      ])
      const store = criarLojaDeTeste()
      store.clientes.push(cliente({ companyId: COMPANY_ID }))
      store.produtos.push(produto({ companyId: COMPANY_ID }))
      const runtime = createAgentRuntime({
        model: modelo,
        useCases: {
          ...store.useCases,
          registerSale: () => Promise.reject(databaseError()),
        },
        confirmations: new InMemoryConfirmations(),
        peers: {
          resolve: async () => ({ companyId: COMPANY_ID, userId: USER_ID, role: 'owner' }),
        },
        aiTurns: { record: async (turn) => void outcomes.push(turn.outcome) },
        onToolFailure: (failure) => reportToolFailure(app, failure),
      })
      registerAgentRoutes(app, { runtime })

      const say = async (text: string) => {
        if (channel === 'app') {
          const response = await app.inject({
            method: 'POST',
            url: '/agent/messages',
            payload: { text },
          })
          expect(response.statusCode).toBe(200)
          return
        }
        const now = new Date()
        const reply = await processMessage(runtime, {
          text,
          requestId: randomUUID(),
          now,
          sentAt: now,
          channel,
          peer: '5541900000000',
        })
        await confirmDelivery(runtime, COMPANY_ID, reply, now)
      }
      await say('vende um café pra Maria no pix')
      await say('fechou')
      await reporter.flush(5_000)

      expect(outcomes.at(-1)).toBe('failed')
      expect(discord.texts()).toHaveLength(1)
      expect(discord.texts()[0]).toContain('**Falha ao registrar uma venda pelo Buddy**')
      expect(discord.texts()[0]).toContain('Onde: `create_sale`')
      expect(discord.texts()[0]).toContain(`Loja: \`${COMPANY_ID}\``)
      expect(sentry.events()).toHaveLength(1)
      expect(sentry.events()[0]).toMatchObject({
        transaction: 'create_sale',
        tags: { tool: 'create_sale', companyId: COMPANY_ID },
      })
      expect([discord.requests[0]!.body, ...sentry.envelopes].join('')).not.toMatch(ANY_PERSONAL)
    },
  )
})

describe('taxa de erro da api', () => {
  it('acima de 2% avisa uma vez; com pouco movimento, nao', async () => {
    const { app, alerts } = await buildApi(undefined)
    const highRate = () => discord.texts().filter((text) => text.includes('Muitos erros na api'))

    await sell(app)
    await alerts.reporter.flush(5_000)
    expect(highRate()).toHaveLength(0)

    for (let i = 0; i < MINIMO_DE_PEDIDOS; i += 1) {
      await app.inject({ method: 'GET', url: '/clientes' })
    }
    await sell(app)
    await sell(app)
    await alerts.reporter.flush(5_000)
    expect(highRate()).toHaveLength(1)
  })
})
