import { randomInt, randomUUID } from 'node:crypto'
import {
  closedAccountSchema,
  closedAccountsOutputSchema,
  type ClosedAccount,
} from '@na-regua/contracts'
import type { UsageEventDeletionDeps } from '@na-regua/core'
import { getClient, migrate } from '@na-regua/db'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { registerErrorHandler } from '../plugins/error-handler.js'
import { registerRateLimit } from '../plugins/rate-limit.js'
import { registerSession } from '../plugins/session.js'
import { registerAdminRoutes } from '../routes/admin.js'
import { registerClosedAccountRoutes } from '../routes/closed-accounts.js'
import {
  FAKE_DELETION_KEY,
  FAKE_PROJECT_ID,
  startFakePrivateApi,
  type FakePrivateApi,
} from '../usage-event-deletion/fake-posthog-private-api.js'
import { createPostHogEventStore } from '../usage-event-deletion/posthog-private-api.js'

/**
 * Apagar os eventos de uso da loja encerrada, ponta a ponta — NR-416, FR-037.
 *
 * Rota, sessao, Postgres e a api privada do PostHog de mentira, com varias lojas
 * guardadas la. O que se prova: so a escolhida some, tudo fica na auditoria, a
 * falha aparece e a repeticao resolve, e quem nao e Super Admin nao chega la.
 */

const DATABASE_URL = process.env.DATABASE_URL
const MIGRATION_URL = process.env.DATABASE_MIGRATION_URL ?? DATABASE_URL

type Composition = typeof import('../composition.js')
type AuthDeps = ReturnType<Composition['buildAuthDeps']>

describe.skipIf(!DATABASE_URL)('contas encerradas, ponta a ponta — NR-416', () => {
  let posthog: FakePrivateApi
  let app: FastifyInstance
  let unconfigured: FastifyInstance
  let adminId: string
  let adminToken: string
  let ownerToken: string

  const sql = () => getClient(DATABASE_URL!)

  async function user(name: string): Promise<string> {
    const [row] = await sql()<{ id: string }[]>`
      INSERT INTO users (name, email) VALUES (${name}, ${`${randomUUID()}@teste.local`}) RETURNING id
    `
    return row!.id
  }

  /** Uma loja com eventos la. `closedHoursAgo` nulo = continua aberta. */
  async function store(name: string, eventCount: number, closedHoursAgo: number | null = 3) {
    const cnpj = `${randomInt(1_000_000, 9_999_999)}${randomInt(1_000_000, 9_999_999)}`
    const [row] = await sql()<{ id: string }[]>`
      INSERT INTO companies (legal_name, cnpj, email, phone, deleted_at)
      VALUES (${name}, ${cnpj}, 'dona@teste.local', '41999990000',
              now() - make_interval(hours => ${closedHoursAgo}::int))
      RETURNING id
    `
    if (eventCount > 0) posthog.store([row!.id], eventCount)
    return row!.id
  }

  const call = (method: 'GET' | 'POST' | 'DELETE', url: string, token = adminToken, on = app) =>
    on.inject({ method, url, headers: { authorization: `Bearer ${token}` } })

  const remove = (id: string, token = adminToken) =>
    call('DELETE', `/admin/empresas/${encodeURIComponent(id)}/eventos-de-uso`, token)
  const check = (id: string, token = adminToken) =>
    call('POST', `/admin/empresas/${id}/eventos-de-uso/conferencia`, token)

  async function listed(id: string): Promise<ClosedAccount | undefined> {
    const body = closedAccountsOutputSchema.parse(
      (await call('GET', '/admin/contas-encerradas')).json(),
    )
    return body.accounts.find((a) => a.companyId === id)
  }

  /** O que a tela Auditoria da Plataforma mostra desta loja, do primeiro ao ultimo. */
  async function trailOf(companyId: string) {
    const r = await call('GET', `/admin/auditoria?actorId=${adminId}&entity=Company`)
    const { entries } = r.json() as {
      entries: { companyId: string; occurredAt: string; after: unknown }[]
    }
    return entries.filter((e) => e.companyId === companyId).reverse()
  }

  async function build(authDeps: AuthDeps, deps: UsageEventDeletionDeps) {
    const instance = Fastify({ logger: false })
    registerErrorHandler(instance)
    await registerRateLimit(instance)
    registerSession(instance, authDeps.sessions)
    registerAdminRoutes(instance, authDeps)
    registerClosedAccountRoutes(instance, deps)
    await instance.ready()
    return instance
  }

  beforeAll(async () => {
    posthog = await startFakePrivateApi()
    vi.stubEnv('API_URL', process.env.API_URL ?? 'http://localhost:3333')
    vi.stubEnv('JWT_SECRET', process.env.JWT_SECRET ?? 'segredo-que-o-e2e-nao-usa')
    vi.stubEnv('REDIS_URL', process.env.REDIS_URL ?? 'redis://localhost:6379')
    vi.stubEnv('SENTRY_ENVIRONMENT', 'dev')
    vi.stubEnv('USAGE_EVENTS_ENABLED', 'false')
    vi.stubEnv('POSTHOG_HOST', posthog.host)
    vi.stubEnv('POSTHOG_PROJECT_ID', FAKE_PROJECT_ID)
    vi.stubEnv('POSTHOG_DELETION_KEY', FAKE_DELETION_KEY)
    const composition: Composition = await import('../composition.js')
    await migrate(MIGRATION_URL!)

    const authDeps = composition.buildAuthDeps()
    const events = await composition.buildUsageEvents(() => {})
    const deps = composition.buildClosedAccountsDeps(events, () => {})
    app = await build(authDeps, deps)
    unconfigured = await build(authDeps, {
      ...deps,
      usageEventStore: createPostHogEventStore({
        key: undefined,
        projectId: undefined,
        host: undefined,
        environment: 'production',
        outgoing: events.outgoing,
        log: () => {},
      }),
    })

    const inOneHour = new Date(Date.now() + 3_600_000)
    adminId = await user('Pessoa da Plataforma')
    await sql()`INSERT INTO platform_admins (user_id, granted_by) VALUES (${adminId}, ${adminId})`
    adminToken = await authDeps.sessions.issue({ userId: adminId, companyId: null }, inOneHour)
    ownerToken = await authDeps.sessions.issue(
      { userId: await user('Pessoa Dona'), companyId: null },
      inOneHour,
    )
  }, 90_000)

  afterEach(() => posthog.answerWith())

  afterAll(async () => {
    vi.unstubAllEnvs()
    await app?.close()
    await unconfigured?.close()
    await posthog?.stop()
  })

  it('apaga so a loja escolhida, e a conferencia diz quando terminou', async () => {
    const bakery = await store('Padaria', 3)
    const market = await store('Mercado', 5)
    const open = await store('Aberta', 7, null)
    const eventsBefore = posthog.eventCount()

    const r = await remove(bakery)
    expect(r.statusCode).toBe(200)
    expect(closedAccountSchema.parse(r.json())).toMatchObject({
      companyId: bakery,
      deletion: { status: 'queued', requestedBy: 'Pessoa da Plataforma' },
    })
    expect((await check(bakery)).json()).toMatchObject({ deletion: { status: 'queued' } })

    posthog.runWeekendBatch()
    expect(posthog.eventCount()).toBe(eventsBefore - 3)
    expect([bakery, market, open].map(posthog.profilesOf)).toEqual([0, 1, 1])

    expect((await check(bakery)).json()).toMatchObject({ deletion: { status: 'completed' } })
    expect((await listed(bakery))?.deletion?.completedAt).toEqual(expect.any(String))
    expect((await listed(market))?.deletion).toBeNull()
    expect(await listed(open)).toBeUndefined()
  })

  it('a falha aparece, fica na auditoria com quem e quando, e repetir resolve', async () => {
    const id = await store('Papelaria', 4)
    posthog.answerWith({ status: 500, body: { detail: 'interno de la' } })

    const failed = await remove(id)
    expect(failed.statusCode).toBe(200)
    expect(failed.json()).toMatchObject({ deletion: { status: 'failed', failure: 'unavailable' } })
    expect(failed.body).not.toMatch(/phx_|interno de la/)
    expect((await listed(id))?.deletion).toMatchObject({ status: 'failed' })

    posthog.answerWith()
    expect((await remove(id)).json()).toMatchObject({
      deletion: { status: 'queued', failure: null },
    })
    expect(posthog.profilesOf(id)).toBe(0)

    const trail = await trailOf(id)
    expect(trail.map((e) => e.after)).toEqual([
      { usageEventDeletion: 'requested' },
      { usageEventDeletion: 'failed', failure: 'unavailable' },
      { usageEventDeletion: 'requested' },
      { usageEventDeletion: 'queued' },
    ])
    expect(trail.every((e) => !Number.isNaN(Date.parse(e.occurredAt)))).toBe(true)
  })

  it('loja que nunca teve evento e sucesso', async () => {
    const r = await remove(await store('Sem Eventos', 0))
    expect(r.json()).toMatchObject({ deletion: { status: 'nothing_found', failure: null } })
  })

  it('aberta, recem-encerrada, inexistente ou que nao e loja: nada chega ao PostHog', async () => {
    const open = await store('Aberta', 2, null)
    const justClosed = await store('Recente', 2, 0)
    const askedBefore = posthog.requests.length

    expect((await remove(open)).statusCode).toBe(409)
    const early = await remove(justClosed)
    expect(early.statusCode).toBe(409)
    expect(early.json().error.message).toContain('menos de uma hora')
    expect((await remove(randomUUID())).statusCode).toBe(404)
    for (const id of ['*', 'undefined', `${open},${justClosed}`]) {
      expect((await remove(id)).statusCode, id).toBeGreaterThanOrEqual(400)
    }
    expect(posthog.requests).toHaveLength(askedBefore)
    expect([open, justClosed].map(posthog.profilesOf)).toEqual([1, 1])
  })

  it('so Super Admin: a dona da loja recebe 403 e nada muda', async () => {
    const id = await store('Protegida', 2)
    const refused = [
      await remove(id, ownerToken),
      await check(id, ownerToken),
      await call('GET', '/admin/contas-encerradas', ownerToken),
    ]
    expect(refused.map((r) => r.statusCode)).toEqual([403, 403, 403])
    expect((await app.inject({ url: '/admin/contas-encerradas' })).statusCode).toBe(401)
    expect(posthog.profilesOf(id)).toBe(1)
    expect((await listed(id))?.deletion).toBeNull()
  })

  it('sem a chave, a lista abre dizendo que nao esta configurada', async () => {
    const id = await store('Sem Chave', 2)
    const list = await call('GET', '/admin/contas-encerradas', adminToken, unconfigured)
    expect(list.statusCode).toBe(200)
    expect(list.json()).toMatchObject({ isDeletionConfigured: false })

    const url = `/admin/empresas/${id}/eventos-de-uso`
    const r = await call('DELETE', url, adminToken, unconfigured)
    expect(r.statusCode).toBe(409)
    expect(r.json().error.message).toContain('não está configurada')
    expect(posthog.profilesOf(id)).toBe(1)
  })
})
