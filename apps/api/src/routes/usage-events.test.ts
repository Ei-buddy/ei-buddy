import type { UsageEventRecord } from '@na-regua/contracts'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { registerErrorHandler } from '../plugins/error-handler.js'
import { registerRateLimit } from '../plugins/rate-limit.js'
import { registerUsageEventRoutes } from './usage-events.js'

/** As rotas dos eventos de uso, pelo ciclo real do Fastify — NR-412. */

const BAKERY = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b01'
const OWNER = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b02'
const CLERK = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b03'
const OTHER_STORE = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b04'

const started = { name: 'sale_started', platform: 'web', screen: '/app/vendas/nova' }
const signup = { name: 'signup_started', platform: 'web', screen: '/criar-conta' }

let app: FastifyInstance
let sent: UsageEventRecord[]

beforeEach(async () => {
  sent = []
  app = Fastify({ logger: false })
  registerErrorHandler(app)
  await registerRateLimit(app)
  app.addHook('onRequest', async (request) => {
    const userId = request.headers['x-user']
    if (typeof userId === 'string') {
      request.principal = { companyId: BAKERY, userId, role: 'owner' }
    }
  })
  registerUsageEventRoutes(app, {
    usageEvents: { isOn: true, send: (event) => void sent.push(event) },
    usageMeasurement: { isMeasured: async () => true },
  })
})

afterEach(async () => {
  await app.close()
})

const post = (payload: object, userId: string | null = OWNER) =>
  app.inject({
    method: 'POST',
    url: '/usage-events',
    headers: userId === null ? {} : { 'x-user': userId },
    payload,
  })

const postAnonymous = (payload: object, headers: Record<string, string> = {}) =>
  app.inject({ method: 'POST', url: '/usage-events/anonymous', headers, payload })

describe('POST /usage-events', () => {
  it('sem sessao, 401', async () => {
    expect((await post({ events: [started] }, null)).statusCode).toBe(401)
    expect(sent).toEqual([])
  })

  it('empresa e usuario no corpo sao ignorados: valem os da sessao', async () => {
    const r = await post({ companyId: OTHER_STORE, userId: CLERK, events: [started] })

    expect(r.statusCode).toBe(202)
    expect(sent).toMatchObject([{ name: 'sale_started', companyId: BAKERY, userId: OWNER }])
  })

  it('um evento ruim e apontado sem ser repetido, e o outro segue', async () => {
    const r = await post({
      events: [{ ...started, screen: '/app/clientes?q=Maria' }, { name: 'Maria' }, started],
    })

    expect(r.statusCode).toBe(202)
    expect(r.json()).toEqual({
      accepted: 1,
      rejected: [
        { index: 0, reason: 'invalid_fields' },
        { index: 1, reason: 'unknown_event' },
      ],
    })
    expect(r.body).not.toContain('Maria')
    expect(sent).toHaveLength(1)
  })

  it('lote vazio, comprido ou pesado demais e recusado inteiro', async () => {
    expect((await post({ events: [] })).statusCode).toBe(400)
    expect((await post({ events: Array(21).fill(started) })).statusCode).toBe(400)
    const heavy = { events: [{ ...started, note: 'x'.repeat(9_000) }] }
    expect((await post(heavy)).statusCode).toBe(400)
    expect(sent).toEqual([])
  })

  it('o limite e de cada pessoa: uma nao gasta o da outra', async () => {
    for (let i = 0; i < 30; i += 1) await post({ events: [started] })

    expect((await post({ events: [started] })).statusCode).toBe(429)
    expect((await post({ events: [started] }, CLERK)).statusCode).toBe(202)
  })
})

describe('POST /usage-events/anonymous', () => {
  it('aceita o cadastro iniciado, sem identificador nem com a sessao aberta', async () => {
    expect((await postAnonymous(signup)).statusCode).toBe(202)
    expect((await postAnonymous(signup, { 'x-user': OWNER })).statusCode).toBe(202)
    expect(sent.map(({ companyId, userId }) => [companyId, userId])).toEqual([
      [null, null],
      [null, null],
    ])
  })

  it('qualquer outro evento, ou identificador no corpo, e recusado', async () => {
    expect((await postAnonymous(started)).statusCode).toBe(400)
    expect((await postAnonymous({ ...signup, companyId: BAKERY })).statusCode).toBe(400)
    expect((await postAnonymous({ ...signup, email: 'maria@exemplo.com' })).statusCode).toBe(400)
    expect(sent).toEqual([])
  })

  it('tem limite por endereco', async () => {
    for (let i = 0; i < 10; i += 1) await postAnonymous(signup)

    expect((await postAnonymous(signup)).statusCode).toBe(429)
  })
})
