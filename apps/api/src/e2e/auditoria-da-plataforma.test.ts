import { randomInt, randomUUID } from 'node:crypto'
import { signupInputSchema } from '@na-regua/contracts'
import { getClient, migrate } from '@na-regua/db'
import Fastify, { type FastifyInstance } from 'fastify'

/* Celular unico por chamada: o cadastro exige e nao aceita repetido. */
function celularDeTeste(): string {
  return `41${randomInt(900_000_000, 999_999_999)}`
}

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { registerErrorHandler } from '../plugins/error-handler.js'
import { registerRateLimit } from '../plugins/rate-limit.js'
import { registerSession } from '../plugins/session.js'
import { registerAdminRoutes } from '../routes/admin.js'
import { registerAuthRoutes } from '../routes/auth.js'

/**
 * Auditoria da plataforma, ponta a ponta — NR-251, DEC-033.
 *
 * Api de verdade, rotas reais, composicao real, Postgres real — o mesmo
 * desenho de `chamados-da-plataforma.test.ts`. O que so aparece na COSTURA:
 *
 * - o que a loja registrou na trilha aparece para o Super Admin, com o nome
 *   da loja (atravessando a RLS pela funcao `SECURITY DEFINER`, e so por ela);
 * - o DONO da loja, que le a trilha da propria loja, recebe 403 aqui: a
 *   auditoria da plataforma e so do Super Admin;
 * - sem sessao, 401; filtro invalido, 400.
 *
 * O Super Admin entra direto no banco, como no bootstrap de producao.
 */

const DATABASE_URL = process.env.DATABASE_URL
const MIGRATION_URL = process.env.DATABASE_MIGRATION_URL ?? DATABASE_URL

type Composicao = typeof import('../composition.js')

function cnpjValido(base12: string): string {
  const digito = (nums: number[], pesos: number[]): number => {
    const resto = nums.reduce((acc, n, i) => acc + n * pesos[i]!, 0) % 11
    return resto < 2 ? 0 : 11 - resto
  }
  const base = base12.split('').map(Number)
  const d1 = digito(base, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2])
  const d2 = digito([...base, d1], [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2])
  return `${base12}${d1}${d2}`
}

/*
 * `Date.now()` sozinho colide: este arquivo e `caminho-critico.test.ts` os
 * dois semeiam o CNPJ pelo relogio, e varios processos de teste sobem no
 * MESMO milissegundo numa maquina rapida — foi isso que causou um 500
 * intermitente aqui (a segunda insercao em `companies_cnpj_unico` estourava
 * a unicidade, sem ninguem ter digitado o mesmo CNPJ de proposito). Os
 * cinco digitos finais do relogio seguem no lugar (mantem o numero
 * reconhecivelmente falso), e os sete da frente vem de `randomInt` — a parte
 * que garante que dois processos nascidos no mesmo milissegundo nao colidem.
 */
const CNPJ = cnpjValido(`${randomInt(1_000_000, 9_999_999)}${String(Date.now()).slice(-5)}`)

describe.skipIf(!DATABASE_URL)('auditoria da plataforma, ponta a ponta — NR-251', () => {
  let app: FastifyInstance
  let adminToken: string
  let donoToken: string
  let comumToken: string
  let donaId: string
  let lojaId: string

  const como = (token: string) => ({ authorization: `Bearer ${token}` })

  beforeAll(async () => {
    vi.stubEnv('API_URL', process.env.API_URL ?? 'http://localhost:3333')
    vi.stubEnv('JWT_SECRET', process.env.JWT_SECRET ?? 'segredo-que-o-e2e-nao-usa')
    vi.stubEnv('REDIS_URL', process.env.REDIS_URL ?? 'redis://localhost:6379')

    const composicao: Composicao = await import('../composition.js')
    await migrate(MIGRATION_URL!)

    app = Fastify({ logger: false })
    registerErrorHandler(app)
    await registerRateLimit(app)
    const authDeps = composicao.buildAuthDeps()
    registerSession(app, authDeps.sessions)
    registerAuthRoutes(app, authDeps)
    registerAdminRoutes(app, authDeps)
    await app.ready()

    const cadastro = signupInputSchema.parse({
      name: 'Dona do Mercadinho',
      email: `dona-${randomUUID()}@loja.local`,
      phone: celularDeTeste(),
      secret: 'senha-de-teste',
      legalName: 'Mercadinho Auditado LTDA',
      cnpj: CNPJ,
      acceptedLegalTerms: true,
    })
    const r = await app.inject({ method: 'POST', url: '/auth/signup', payload: cadastro })
    expect(r.statusCode).toBe(201)
    donoToken = r.json().token
    donaId = r.json().userId

    const sql = getClient(DATABASE_URL!)
    const [loja] = await sql<{ id: string }[]>`SELECT id FROM companies WHERE cnpj = ${CNPJ}`
    lojaId = loja!.id
    /* Um registro conhecido na trilha da loja, direto no banco: o teste e da
       LEITURA entre lojas, nao de quem grava. */
    await sql`
      INSERT INTO audit_logs
        (company_id, entity, entity_id, action, actor_id, channel, occurred_at, before, after)
      VALUES (${lojaId}, 'Product', ${randomUUID()}, 'updated', ${donaId}, 'app',
              '2026-12-01T12:00:00Z', ${sql.json({ price: 1000 })}, ${sql.json({ price: 1200 })})
    `
    const [adm] = await sql<{ id: string }[]>`
      INSERT INTO users (name, email) VALUES ('Gustavo da Plataforma', ${`sa-${randomUUID()}@plataforma.local`})
      RETURNING id
    `
    await sql`INSERT INTO platform_admins (user_id, granted_by) VALUES (${adm!.id}, ${adm!.id})`
    adminToken = await authDeps.sessions.issue(
      { userId: adm!.id, companyId: null },
      new Date(Date.now() + 3_600_000),
    )
    const [com] = await sql<{ id: string }[]>`
      INSERT INTO users (name, email) VALUES ('Sem Poder', ${`co-${randomUUID()}@local`}) RETURNING id
    `
    comumToken = await authDeps.sessions.issue(
      { userId: com!.id, companyId: null },
      new Date(Date.now() + 3_600_000),
    )
  }, 90_000)

  afterAll(async () => {
    await app?.close()
  })

  it('o Super Admin ve quem agiu e a trilha, com o nome da loja', async () => {
    const pessoas = await app.inject({
      method: 'GET',
      url: '/admin/auditoria/pessoas',
      headers: como(adminToken),
    })
    expect(pessoas.statusCode).toBe(200)
    const dona = pessoas.json().actors.find((p: { actorId: string }) => p.actorId === donaId)
    expect(dona).toMatchObject({ actorName: 'Dona do Mercadinho', companies: 1 })
    expect(dona.entries).toBeGreaterThanOrEqual(1)

    const trilha = await app.inject({
      method: 'GET',
      url: `/admin/auditoria?actorId=${donaId}&entity=Product&pageSize=10`,
      headers: como(adminToken),
    })
    expect(trilha.statusCode).toBe(200)
    expect(trilha.json()).toMatchObject({ total: 1, page: 1, pageSize: 10 })
    expect(trilha.json().entries[0]).toMatchObject({
      companyId: lojaId,
      companyName: 'Mercadinho Auditado LTDA',
      actorName: 'Dona do Mercadinho',
      entity: 'Product',
      action: 'updated',
      before: { price: 1000 },
      after: { price: 1200 },
    })
  })

  it('o dono da loja e quem nao e Super Admin: 403; sem sessao: 401', async () => {
    for (const url of ['/admin/auditoria/pessoas', '/admin/auditoria']) {
      expect((await app.inject({ method: 'GET', url, headers: como(donoToken) })).statusCode).toBe(
        403,
      )
      expect((await app.inject({ method: 'GET', url, headers: como(comumToken) })).statusCode).toBe(
        403,
      )
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(401)
    }
  })

  it('filtro invalido: 400; pessoa com id torto: 404, como em toda a api', async () => {
    const consultas = [
      'pageSize=999',
      'action=qualquer',
      'from=2026-12-02&to=2026-12-01',
      'outro=1',
    ]
    const respostas: string[] = []
    for (const query of consultas) {
      const r = await app.inject({
        method: 'GET',
        url: `/admin/auditoria?${query}`,
        headers: como(adminToken),
      })
      respostas.push(`${query} -> ${r.statusCode}`)
    }
    expect(respostas).toEqual(consultas.map((q) => `${q} -> 400`))

    /* O `22P02` do banco vira "registro inexistente" no tratador de erros. */
    const torto = await app.inject({
      method: 'GET',
      url: '/admin/auditoria?actorId=nao-e-uuid',
      headers: como(adminToken),
    })
    expect(torto.statusCode).toBe(404)
  })
})
