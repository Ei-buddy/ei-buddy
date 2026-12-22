import { randomInt, randomUUID } from 'node:crypto'
import {
  platformMetricsOutputSchema,
  signupInputSchema,
  type CompanyFunnel,
  type PlatformMetricsOutput,
} from '@na-regua/contracts'
import { getClient, migrate } from '@na-regua/db'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { registerErrorHandler } from '../plugins/error-handler.js'
import { registerRateLimit } from '../plugins/rate-limit.js'
import { registerSession } from '../plugins/session.js'
import { registerAdminRoutes } from '../routes/admin.js'
import { registerAuthRoutes } from '../routes/auth.js'
import { registerCadastroRoutes } from '../routes/cadastro.js'

/**
 * Metricas da plataforma, ponta a ponta — NR-310.
 *
 * As contas estao provadas em `core` e no Postgres. Aqui fica o que so aparece
 * na costura: a sessao de Super Admin ABERTA de verdade nao conta como uso, a
 * leitura e a marca deixam rastro, e quem nao pode recebe 403.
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

describe.skipIf(!DATABASE_URL)('metricas da plataforma, ponta a ponta — NR-310', () => {
  let app: FastifyInstance
  let adminId: string
  let adminToken: string
  let ownerToken: string
  let companyId: string

  const as = (token: string) => ({ authorization: `Bearer ${token}` })

  const metrics = (query = '', token = adminToken) =>
    app.inject({ method: 'GET', url: `/admin/metricas${query}`, headers: as(token) })

  const mark = (id: string, payload: object, token = adminToken) =>
    app.inject({
      method: 'PUT',
      url: `/admin/empresas/${id}/teste`,
      headers: as(token),
      payload,
    })

  async function funnelOf(query = ''): Promise<CompanyFunnel | undefined> {
    const body: PlatformMetricsOutput = (await metrics(query)).json()
    return body.funnel.find((f) => f.companyId === companyId)
  }

  const createProduct = (token: string) =>
    app.inject({
      method: 'POST',
      url: '/produtos',
      headers: as(token),
      payload: {
        description: 'Cafe 500g',
        unitOfMeasure: 'un',
        salePriceCents: 1990,
        costPriceCents: 1200,
      },
    })

  beforeAll(async () => {
    vi.stubEnv('API_URL', process.env.API_URL ?? 'http://localhost:3333')
    vi.stubEnv('JWT_SECRET', process.env.JWT_SECRET ?? 'segredo-que-o-e2e-nao-usa')
    vi.stubEnv('REDIS_URL', process.env.REDIS_URL ?? 'redis://localhost:6379')
    vi.stubEnv('USD_BRL_RATE', '')

    const composition: Composition = await import('../composition.js')
    await migrate(MIGRATION_URL!)

    app = Fastify({ logger: false })
    registerErrorHandler(app)
    await registerRateLimit(app)
    const authDeps = composition.buildAuthDeps()
    registerSession(app, authDeps.sessions)
    registerAuthRoutes(app, authDeps)
    registerAdminRoutes(app, authDeps)
    registerCadastroRoutes(app, composition.buildCadastroDeps())
    await app.ready()

    const signup = await app.inject({
      method: 'POST',
      url: '/auth/signup',
      payload: signupInputSchema.parse({
        name: 'Dona Medida',
        email: `dona-${randomUUID()}@loja.local`,
        phone: `41${randomInt(900_000_000, 999_999_999)}`,
        secret: 'senha-de-teste',
        legalName: 'Loja Medida LTDA',
        cnpj: CNPJ,
        acceptedLegalTerms: true,
      }),
    })
    expect(signup.statusCode).toBe(201)
    ownerToken = signup.json().token

    const sql = getClient(DATABASE_URL!)
    const [company] = await sql<{ id: string }[]>`SELECT id FROM companies WHERE cnpj = ${CNPJ}`
    companyId = company!.id
    const [admin] = await sql<{ id: string }[]>`
      INSERT INTO users (name, email)
      VALUES ('Pessoa da Plataforma', ${`sa-${randomUUID()}@plataforma.local`}) RETURNING id
    `
    adminId = admin!.id
    await sql`INSERT INTO platform_admins (user_id, granted_by) VALUES (${adminId}, ${adminId})`
    adminToken = await authDeps.sessions.issue(
      { userId: adminId, companyId: null },
      new Date(Date.now() + 3_600_000),
    )
  }, 90_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await app?.close()
  })

  it('responde no contrato, e sem cotacao a M7 nao tem valor', async () => {
    const r = await metrics()
    expect(r.statusCode).toBe(200)
    const body = platformMetricsOutputSchema.parse(r.json())
    expect(body.metrics.map((m) => m.id)).toEqual(['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7'])
    expect(body.metrics[6]).toMatchObject({ status: 'no_data' })
  })

  it('o produto cadastrado em sessao de Super Admin nao avanca o funil; o da dona, sim', async () => {
    const entered = await app.inject({
      method: 'POST',
      url: '/admin/entrar',
      headers: as(adminToken),
      payload: { companyId, justification: 'Ajudando a cadastrar o primeiro produto' },
    })
    expect(entered.statusCode).toBeLessThan(300)
    expect((await createProduct(adminToken)).statusCode).toBe(201)
    await app.inject({ method: 'POST', url: '/admin/sair', headers: as(adminToken) })

    const before = await funnelOf()
    expect(before?.steps.find((s) => s.step === 'first_product')?.completedAt).toBeNull()

    expect((await createProduct(ownerToken)).statusCode).toBe(201)
    const after = await funnelOf()
    expect(after?.steps.find((s) => s.step === 'first_product')?.completedAt).not.toBeNull()
    expect(after).toMatchObject({ currentStep: 'first_sale', daysStalled: 0 })
  })

  it('a loja marcada sai das reais, e a marca aparece na auditoria da plataforma', async () => {
    expect((await mark(companyId, { isTest: true })).statusCode).toBe(204)
    expect(await funnelOf()).toBeUndefined()
    expect(await funnelOf('?stores=test')).toMatchObject({ isTest: true })

    const trail = await app.inject({
      method: 'GET',
      url: `/admin/auditoria?actorId=${adminId}&entity=Company`,
      headers: as(adminToken),
    })
    expect(trail.json().entries[0]).toMatchObject({
      companyId,
      action: 'updated',
      before: { isTest: false },
      after: { isTest: true },
    })

    expect((await mark(companyId, { isTest: false })).statusCode).toBe(204)
    expect(await funnelOf()).toMatchObject({ isTest: false })
  })

  it('cada leitura fica registrada com quem leu', async () => {
    const sql = getClient(DATABASE_URL!)
    const count = async () => {
      const [row] = await sql<{ total: number }[]>`
        SELECT count(*)::int AS total FROM platform_admin_reads WHERE admin_user_id = ${adminId}
      `
      return row!.total
    }
    const before = await count()
    await metrics('?stores=test')
    await metrics('', ownerToken)
    expect(await count()).toBe(before + 1)
  })

  it('a dona recebe 403, e sem sessao e 401', async () => {
    expect((await metrics('', ownerToken)).statusCode).toBe(403)
    expect((await mark(companyId, { isTest: true }, ownerToken)).statusCode).toBe(403)
    expect((await app.inject({ method: 'GET', url: '/admin/metricas' })).statusCode).toBe(401)
    const anonymous = await app.inject({
      method: 'PUT',
      url: `/admin/empresas/${companyId}/teste`,
      payload: { isTest: true },
    })
    expect(anonymous.statusCode).toBe(401)
  })

  it('pedido torto e 400; loja que nao existe e 404', async () => {
    for (const query of ['?month=2026-13', '?month=2999-01', '?stores=todas', '?outro=1']) {
      expect([query, (await metrics(query)).statusCode]).toEqual([query, 400])
    }
    expect((await mark(companyId, { isTest: 'sim' })).statusCode).toBe(400)
    expect((await mark(randomUUID(), { isTest: true })).statusCode).toBe(404)
    expect((await mark('nao-e-uuid', { isTest: true })).statusCode).toBe(404)
  })
})
