import { randomInt, randomUUID } from 'node:crypto'
import { policyChangeNoticeSchema, type AnnouncedPolicyChange } from '@na-regua/contracts'
import { getClient, migrate } from '@na-regua/db'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { registerErrorHandler } from '../plugins/error-handler.js'
import { registerRateLimit } from '../plugins/rate-limit.js'
import { registerSession } from '../plugins/session.js'
import { registerAdminRoutes } from '../routes/admin.js'
import { registerLegalRoutes, type LegalRouteDeps } from '../routes/legal.js'

/**
 * O aviso de que a politica vai mudar, ponta a ponta — NR-415, FR-034.
 *
 * Rota, sessao e Postgres de verdade. So o anuncio e do teste: no codigo ele fica
 * desligado ate alguem anunciar uma mudanca.
 */

const DATABASE_URL = process.env.DATABASE_URL
const MIGRATION_URL = process.env.DATABASE_MIGRATION_URL ?? DATABASE_URL

const CHANGE: AnnouncedPolicyChange = {
  version: '2099-01-15',
  summary: 'O prazo dos registros de uso muda.',
  details: ['Os registros de uso passam a ficar por seis meses.'],
}
const NOTICE = { change: { version: CHANGE.version, summary: CHANGE.summary } }
const NOTHING = { change: null }

type Composition = typeof import('../composition.js')
type AuthDeps = ReturnType<Composition['buildAuthDeps']>

describe.skipIf(!DATABASE_URL)('aviso de mudanca da politica, ponta a ponta — NR-415', () => {
  let authDeps: AuthDeps
  let legalDeps: LegalRouteDeps
  let app: FastifyInstance
  let withoutAnnouncement: FastifyInstance
  let withBrokenRecord: FastifyInstance

  /* O dono do banco, para semear e espiar: a aplicacao nao le a tabela. */
  const sql = () => getClient(MIGRATION_URL!)

  async function user(name: string): Promise<string> {
    const [row] = await sql()<{ id: string }[]>`
      INSERT INTO users (name, email) VALUES (${name}, ${`${randomUUID()}@teste.local`}) RETURNING id
    `
    return row!.id
  }

  async function companyOf(...userIds: string[]): Promise<string> {
    const cnpj = `${randomInt(1_000_000, 9_999_999)}${randomInt(1_000_000, 9_999_999)}`
    const [row] = await sql()<{ id: string }[]>`
      INSERT INTO companies (legal_name, cnpj, email, phone)
      VALUES ('Loja do Aviso', ${cnpj}, 'dona@teste.local', '41999990000') RETURNING id
    `
    for (const userId of userIds) {
      await sql()`
        INSERT INTO company_users (company_id, user_id, role)
        VALUES (${row!.id}, ${userId}, 'owner')
      `
    }
    return row!.id
  }

  const session = (userId: string, companyId: string | null) =>
    authDeps.sessions.issue(
      companyId === null ? { userId, companyId } : { userId, companyId, role: 'owner' },
      new Date(Date.now() + 3_600_000),
    )

  async function notice(token: string, on = app) {
    const r = await on.inject({
      method: 'GET',
      url: '/legal/aviso-de-mudanca',
      headers: { authorization: `Bearer ${token}` },
    })
    expect(r.statusCode).toBe(200)
    return policyChangeNoticeSchema.parse(r.json())
  }

  const seen = (token: string, payload: object = { version: CHANGE.version }, on = app) =>
    on.inject({
      method: 'POST',
      url: '/legal/aviso-de-mudanca/visto',
      headers: { authorization: `Bearer ${token}` },
      payload,
    })

  const viewsOf = (userId: string) => sql()<{ policy_version: string; seen_at: Date }[]>`
    SELECT policy_version, seen_at FROM policy_notice_views WHERE user_id = ${userId}
  `

  async function build(deps: LegalRouteDeps) {
    const instance = Fastify({ logger: false })
    registerErrorHandler(instance)
    await registerRateLimit(instance)
    registerSession(instance, authDeps.sessions)
    registerAdminRoutes(instance, authDeps)
    registerLegalRoutes(instance, deps)
    await instance.ready()
    return instance
  }

  beforeAll(async () => {
    vi.stubEnv('API_URL', process.env.API_URL ?? 'http://localhost:3333')
    vi.stubEnv('JWT_SECRET', process.env.JWT_SECRET ?? 'segredo-que-o-e2e-nao-usa')
    vi.stubEnv('REDIS_URL', process.env.REDIS_URL ?? 'redis://localhost:6379')
    const composition: Composition = await import('../composition.js')
    await migrate(MIGRATION_URL!)

    authDeps = composition.buildAuthDeps()
    legalDeps = { ...composition.buildLegalDeps(authDeps), announcedPolicyChange: CHANGE }
    app = await build(legalDeps)
    withoutAnnouncement = await build({ ...legalDeps, announcedPolicyChange: null })
    withBrokenRecord = await build({
      ...legalDeps,
      policyNoticeViews: {
        ...legalDeps.policyNoticeViews,
        record: () => Promise.reject(new Error('banco fora do ar')),
      },
    })
  }, 90_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await Promise.all([app?.close(), withoutAnnouncement?.close(), withBrokenRecord?.close()])
  })

  it('a dona de duas lojas ve uma vez so, e fica gravado quem viu e quando', async () => {
    const ana = await user('Ana')
    const inOne = await session(ana, await companyOf(ana))
    const inTwo = await session(ana, await companyOf(ana))
    expect(await notice(inOne)).toEqual(NOTICE)
    expect(await viewsOf(ana)).toEqual([])

    const r = await seen(inOne)

    expect(r.statusCode).toBe(200)
    expect(r.json()).toEqual(NOTHING)
    expect(await notice(inOne)).toEqual(NOTHING)
    expect(await notice(inTwo)).toEqual(NOTHING)
    /* O segundo toque, no outro aparelho, nao muda a data. */
    const [first] = await viewsOf(ana)
    expect(first).toEqual({ policy_version: CHANGE.version, seen_at: expect.any(Date) })
    await seen(inTwo)
    expect(await viewsOf(ana)).toEqual([first])
  })

  it('quem entrou e ainda nao escolheu loja tambem e avisado', async () => {
    const ana = await user('Ana')
    const token = await session(ana, null)

    expect(await notice(token)).toEqual(NOTICE)
    expect((await seen(token)).json()).toEqual(NOTHING)
    expect(await viewsOf(ana)).toHaveLength(1)
  })

  it('se o registro falha, o aviso volta', async () => {
    const ana = await user('Ana')
    const token = await session(ana, await companyOf(ana))

    expect((await seen(token, undefined, withBrokenRecord)).statusCode).toBe(500)

    expect(await notice(token)).toEqual(NOTICE)
  })

  it('Super Admin na loja de outra pessoa nao ve o aviso nem registra em nome de ninguem', async () => {
    const [owner, admin] = [await user('Dona'), await user('Pessoa da Plataforma')]
    const companyId = await companyOf(owner)
    await sql()`INSERT INTO platform_admins (user_id, granted_by) VALUES (${admin}, ${admin})`
    const token = await session(admin, null)
    const entered = await app.inject({
      method: 'POST',
      url: '/admin/entrar',
      headers: { authorization: `Bearer ${token}` },
      payload: { companyId, justification: 'Conferir o aviso com a dona' },
    })
    expect(entered.statusCode).toBeLessThan(300)

    expect(await notice(token)).toEqual(NOTHING)
    expect((await seen(token)).json()).toEqual(NOTHING)

    expect(await viewsOf(admin)).toEqual([])
    expect(await viewsOf(owner)).toEqual([])
    expect(await notice(await session(owner, companyId))).toEqual(NOTICE)
  })

  it('sem mudanca anunciada, nada aparece', async () => {
    const token = await session(await user('Ana'), null)

    expect(await notice(token, withoutAnnouncement)).toEqual(NOTHING)
  })

  it('recusa quem nao entrou, e corpo sem a versao', async () => {
    const token = await session(await user('Ana'), null)

    expect((await seen(token, {})).statusCode).toBe(400)
    expect((await seen('token-que-nao-existe')).statusCode).toBe(401)
    expect((await app.inject({ method: 'GET', url: '/legal/aviso-de-mudanca' })).statusCode).toBe(
      401,
    )
  })
})
