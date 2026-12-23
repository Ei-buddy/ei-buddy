import { randomInt, randomUUID } from 'node:crypto'
import { signupInputSchema } from '@na-regua/contracts'
import { getClient, migrate } from '@na-regua/db'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { registerErrorHandler } from '../plugins/error-handler.js'
import { registerRateLimit } from '../plugins/rate-limit.js'
import { registerSession } from '../plugins/session.js'
import { registerAdminRoutes } from '../routes/admin.js'
import { registerAuthRoutes } from '../routes/auth.js'
import { registerUsageEventRoutes } from '../routes/usage-events.js'
import {
  FAKE_PROJECT_KEY,
  startFakePostHog,
  type FakePostHog,
} from '../usage-events/fake-posthog.js'
import type { UsageEvents } from '../usage-events/posthog-sink.js'

/**
 * Um evento de uso, da rota ao PostHog — NR-412.
 *
 * Sessao, banco e SDK de verdade; so o endereco do PostHog e o de um servidor
 * nosso. `close` entrega a fila, como no encerramento da api: por isso cada teste
 * monta a sua, e so le o que chegou depois de encerrar.
 */

const DATABASE_URL = process.env.DATABASE_URL
const MIGRATION_URL = process.env.DATABASE_MIGRATION_URL ?? DATABASE_URL

type Composition = typeof import('../composition.js')

function validCnpj(base12: string): string {
  const digit = (nums: number[], weights: number[]): number => {
    const rest = nums.reduce((acc, n, i) => acc + n * weights[i]!, 0) % 11
    return rest < 2 ? 0 : 11 - rest
  }
  const base = base12.split('').map(Number)
  const d1 = digit(base, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2])
  const d2 = digit([...base, d1], [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2])
  return `${base12}${d1}${d2}`
}

const CNPJ = validCnpj(`${randomInt(1_000_000, 9_999_999)}${String(Date.now()).slice(-5)}`)

const OWNER = {
  name: 'Dona Discreta',
  email: `dona-${randomUUID()}@loja.local`,
  phone: `41${randomInt(900_000_000, 999_999_999)}`,
}

const saleStarted = { name: 'sale_started', platform: 'web', screen: '/app/vendas/nova' }

describe.skipIf(!DATABASE_URL)('eventos de uso, ponta a ponta — NR-412', () => {
  let composition: Composition
  let posthog: FakePostHog
  let adminToken: string
  let ownerToken: string
  let companyId: string
  let ownerId: string

  const as = (token: string) => ({ authorization: `Bearer ${token}` })

  /** Sobe a api, usa, e encerra: devolve o que chegou ao PostHog nesse meio. */
  async function received(use: (app: FastifyInstance) => Promise<void>) {
    const already = posthog.events.length
    const usageEvents: UsageEvents = await composition.buildUsageEvents(() => {})
    expect(usageEvents.offReason).toBeUndefined()

    const app = Fastify({ logger: false })
    registerErrorHandler(app)
    await registerRateLimit(app)
    const authDeps = composition.buildAuthDeps()
    registerSession(app, authDeps.sessions)
    registerAuthRoutes(app, authDeps)
    registerAdminRoutes(app, authDeps)
    registerUsageEventRoutes(app, composition.buildUsageEventsDeps(usageEvents))
    await app.ready()

    try {
      await use(app)
    } finally {
      await app.close()
      await usageEvents.close(2_000)
    }
    return posthog.events.slice(already)
  }

  async function startSale(app: FastifyInstance, token: string, over: object = {}) {
    const r = await app.inject({
      method: 'POST',
      url: '/usage-events',
      headers: { ...as(token), 'x-forwarded-for': '203.0.113.7' },
      payload: { events: [saleStarted], ...over },
    })
    expect(r.statusCode).toBe(202)
    return r.json()
  }

  const measure = (app: FastifyInstance, isMeasured: boolean, token = adminToken) =>
    app.inject({
      method: 'PUT',
      url: `/admin/empresas/${companyId}/medicao`,
      headers: as(token),
      payload: { isMeasured },
    })

  beforeAll(async () => {
    posthog = await startFakePostHog()
    vi.stubEnv('API_URL', process.env.API_URL ?? 'http://localhost:3333')
    vi.stubEnv('JWT_SECRET', process.env.JWT_SECRET ?? 'segredo-que-o-e2e-nao-usa')
    vi.stubEnv('REDIS_URL', process.env.REDIS_URL ?? 'redis://localhost:6379')
    vi.stubEnv('SENTRY_ENVIRONMENT', '')
    vi.stubEnv('USAGE_EVENTS_ENABLED', 'true')
    vi.stubEnv('POSTHOG_PROJECT_KEY', FAKE_PROJECT_KEY)
    vi.stubEnv('POSTHOG_HOST', posthog.host)

    composition = await import('../composition.js')
    await migrate(MIGRATION_URL!)

    await received(async (app) => {
      const signup = await app.inject({
        method: 'POST',
        url: '/auth/signup',
        payload: signupInputSchema.parse({
          ...OWNER,
          secret: 'senha-de-teste',
          legalName: 'Loja Discreta LTDA',
          cnpj: CNPJ,
          acceptedLegalTerms: true,
        }),
      })
      expect(signup.statusCode).toBe(201)
      ownerToken = signup.json().token
    })

    const sql = getClient(DATABASE_URL!)
    const [company] = await sql<{ id: string }[]>`SELECT id FROM companies WHERE cnpj = ${CNPJ}`
    companyId = company!.id
    const [owner] = await sql<{ id: string }[]>`SELECT id FROM users WHERE email = ${OWNER.email}`
    ownerId = owner!.id
    const [admin] = await sql<{ id: string }[]>`
      INSERT INTO users (name, email)
      VALUES ('Pessoa da Plataforma', ${`sa-${randomUUID()}@plataforma.local`}) RETURNING id
    `
    await sql`INSERT INTO platform_admins (user_id, granted_by) VALUES (${admin!.id}, ${admin!.id})`
    adminToken = await composition
      .buildAuthDeps()
      .sessions.issue({ userId: admin!.id, companyId: null }, new Date(Date.now() + 3_600_000))
  }, 90_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await posthog?.stop()
  })

  it('a venda iniciada na tela chega com a loja e a pessoa da sessao, e nada mais', async () => {
    const events = await received(async (app) => {
      expect(
        await startSale(app, ownerToken, {
          companyId: randomUUID(),
          userId: randomUUID(),
          events: [saleStarted, { ...saleStarted, note: OWNER.name }],
        }),
      ).toEqual({ accepted: 1, rejected: [{ index: 1, reason: 'invalid_fields' }] })
    })

    expect(events).toEqual([
      {
        event: 'sale_started',
        uuid: expect.any(String),
        distinct_id: companyId,
        timestamp: expect.any(String),
        options: { process_person_profile: true },
        properties: {
          platform: 'web',
          screen: '/app/vendas/nova',
          user_id: ownerId,
          $geoip_disable: true,
        },
      },
    ])
  })

  it('o cadastro iniciado chega sem loja e sem pessoa', async () => {
    const events = await received(async (app) => {
      const r = await app.inject({
        method: 'POST',
        url: '/usage-events/anonymous',
        headers: as(ownerToken),
        payload: { name: 'signup_started', platform: 'web', screen: '/criar-conta' },
      })
      expect(r.statusCode).toBe(202)
    })

    expect(events).toHaveLength(1)
    expect(events[0]?.distinct_id).not.toBe(companyId)
    expect(JSON.stringify(events)).not.toContain(ownerId)
  })

  it('a loja que pede para nao ser medida para na hora, e volta se quiser', async () => {
    const whileOff = await received(async (app) => {
      expect((await measure(app, false, ownerToken)).statusCode).toBe(403)
      expect((await measure(app, false)).statusCode).toBe(204)
      const setting = await app.inject({
        method: 'GET',
        url: `/admin/empresas/${companyId}/medicao`,
        headers: as(adminToken),
      })
      expect(setting.json()).toEqual({ isMeasured: false })
      expect(await startSale(app, ownerToken)).toEqual({ accepted: 1, rejected: [] })
    })
    expect(whileOff).toEqual([])

    const backOn = await received(async (app) => {
      expect((await measure(app, true)).statusCode).toBe(204)
      await startSale(app, ownerToken)
    })
    expect(backOn).toHaveLength(1)
  })

  it('o Super Admin dentro da loja nao e contado', async () => {
    const events = await received(async (app) => {
      const entered = await app.inject({
        method: 'POST',
        url: '/admin/entrar',
        headers: as(adminToken),
        payload: { companyId, justification: 'Vendo uma duvida da loja no caixa' },
      })
      expect(entered.statusCode).toBeLessThan(300)
      await startSale(app, adminToken)
      await app.inject({ method: 'POST', url: '/admin/sair', headers: as(adminToken) })
    })
    expect(events).toEqual([])
  })

  it('nada do que saiu em toda a suite identifica a dona ou a loja', () => {
    const everything = posthog.requests.join('\n')
    expect(everything).toContain('sale_started')
    const personal = [...Object.values(OWNER), CNPJ, 'Discreta', '203.0.113.7', ownerToken]
    for (const value of personal) expect(everything).not.toContain(value)
  })
})
