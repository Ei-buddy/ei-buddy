import { randomUUID } from 'node:crypto'
import postgres, { type Sql } from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { migrate } from './migrate.js'
import { createPlatformAuditQueries } from './platform-audit-repository.js'
import { conectarComoAplicacao, type ConexaoDeAplicacao } from './test-support.js'
import { withTenant } from './tenant.js'

/**
 * Auditoria da plataforma — NR-251, DEC-033. O que so o banco garante: as
 * funcoes atravessam lojas SO para Super Admin, cada registro diz em que loja
 * aconteceu, e quem nao existe mais continua na trilha.
 *
 * Roda pelo papel COMUM da aplicacao: com superusuario, atravessar lojas nao
 * provaria nada. O banco de teste e compartilhado, entao a suite filtra pela
 * pessoa que ela mesma cria.
 */

const DATABASE_URL = process.env.DATABASE_URL
const MIGRATION_URL = process.env.DATABASE_MIGRATION_URL ?? DATABASE_URL

/* CNPJ por contador: a suite cria duas lojas no mesmo milissegundo. */
let sequencia = 0
const cnpjUnico = () =>
  `${String(Date.now()).slice(-9)}${String((sequencia += 1)).padStart(5, '0')}`

describe.skipIf(!DATABASE_URL)('auditoria da plataforma — NR-251', () => {
  let admin: Sql
  let sql: Sql
  let aplicacao: ConexaoDeAplicacao
  let queries: ReturnType<typeof createPlatformAuditQueries>
  let lojaA: string
  let lojaB: string
  let superAdmin: string
  let dona: string
  /* Quem agiu e depois deixou de existir: sem linha em `users`. */
  const removido = randomUUID()

  async function loja(nome: string, fantasia: string | null): Promise<string> {
    const id = randomUUID()
    await withTenant(
      sql,
      id,
      (tx) => tx`
        INSERT INTO companies (id, legal_name, trade_name, cnpj, email, phone)
        VALUES (${id}, ${nome}, ${fantasia}, ${cnpjUnico()}, ${`c-${id}@teste.local`}, '41999990000')
      `,
    )
    return id
  }

  async function registrar(
    empresa: string,
    actorId: string,
    entity: string,
    action: 'created' | 'updated',
    occurredAt: string,
  ): Promise<void> {
    await withTenant(
      sql,
      empresa,
      (tx) => tx`
        INSERT INTO audit_logs
          (company_id, entity, entity_id, action, actor_id, channel, occurred_at, before, after)
        VALUES (
          ${empresa}, ${entity}, ${randomUUID()}, ${action}, ${actorId}, 'app', ${occurredAt},
          ${action === 'created' ? null : tx.json({ price: 1000 })},
          ${tx.json({ price: 1200 })}
        )
      `,
    )
  }

  beforeAll(async () => {
    admin = postgres(MIGRATION_URL!, { max: 1, onnotice: () => undefined })
    await migrate(MIGRATION_URL!)
    aplicacao = await conectarComoAplicacao(admin, MIGRATION_URL!)
    sql = aplicacao.sql
    queries = createPlatformAuditQueries(sql)

    lojaA = await loja('Loja Auditada A LTDA', 'Loja Auditada A')
    lojaB = await loja('Loja Auditada B LTDA', null)

    const [u1] = await admin<{ id: string }[]>`
      INSERT INTO users (name, email) VALUES ('Super Auditor', ${`sa-${randomUUID()}@local`}) RETURNING id
    `
    const [u2] = await admin<{ id: string }[]>`
      INSERT INTO users (name, email) VALUES ('Dona Auditada', ${`da-${randomUUID()}@local`}) RETURNING id
    `
    superAdmin = u1!.id
    dona = u2!.id
    await admin`INSERT INTO platform_admins (user_id, granted_by) VALUES (${superAdmin}, ${superAdmin})`

    /* A dona age nas duas lojas; quem saiu, so na A. */
    await registrar(lojaA, dona, 'Product', 'created', '2026-11-30T10:00:00Z')
    await registrar(lojaB, dona, 'Sale', 'created', '2026-12-01T09:00:00Z')
    await registrar(lojaA, dona, 'Product', 'updated', '2026-12-01T11:00:00Z')
    await registrar(lojaA, removido, 'Customer', 'updated', '2026-12-01T08:00:00Z')
  }, 60_000)

  afterAll(async () => {
    await aplicacao?.encerrar()
    await admin?.end({ timeout: 5 })
  })

  it('so Super Admin atravessa lojas', async () => {
    await expect(queries.listActors(dona)).rejects.toThrow(/Somente Super Admin/)
    await expect(queries.list(dona, { page: 1, pageSize: 10 })).rejects.toThrow(
      /Somente Super Admin/,
    )
  })

  it('a pessoa aparece uma vez, com as acoes e as lojas somadas', async () => {
    const pessoas = await queries.listActors(superAdmin)

    expect(pessoas.find((p) => p.actorId === dona)).toEqual({
      actorId: dona,
      actorName: 'Dona Auditada',
      entries: 3,
      companies: 2,
      lastActionAt: '2026-12-01T11:00:00.000Z',
    })
    /* Quem nao existe mais continua na lista, sem nome. */
    expect(pessoas.find((p) => p.actorId === removido)).toMatchObject({
      actorName: null,
      entries: 1,
      companies: 1,
    })
  })

  it('a trilha da pessoa junta as lojas, com o nome de cada uma, do mais recente ao mais antigo', async () => {
    const r = await queries.list(superAdmin, { actorId: dona, page: 1, pageSize: 10 })

    expect(r.total).toBe(3)
    expect(
      r.entries.map((e) => [e.companyId, e.companyName, e.entity, e.action, e.occurredAt]),
    ).toEqual([
      [lojaA, 'Loja Auditada A', 'Product', 'updated', '2026-12-01T11:00:00.000Z'],
      /* Sem nome fantasia, vale a razao social. */
      [lojaB, 'Loja Auditada B LTDA', 'Sale', 'created', '2026-12-01T09:00:00.000Z'],
      [lojaA, 'Loja Auditada A', 'Product', 'created', '2026-11-30T10:00:00.000Z'],
    ])
    expect(r.entries[0]).toMatchObject({
      actorName: 'Dona Auditada',
      channel: 'app',
      before: { price: 1000 },
      after: { price: 1200 },
    })
  })

  it('filtra por entidade, acao e periodo, e pagina com o total do filtro', async () => {
    const produtos = await queries.list(superAdmin, {
      actorId: dona,
      entity: 'Product',
      page: 1,
      pageSize: 10,
    })
    expect(produtos.entries.map((e) => e.entity)).toEqual(['Product', 'Product'])

    const criacoes = await queries.list(superAdmin, {
      actorId: dona,
      action: 'created',
      page: 1,
      pageSize: 10,
    })
    expect(criacoes.total).toBe(2)

    const doDia = await queries.list(superAdmin, {
      actorId: dona,
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-01T10:00:00.000Z',
      page: 1,
      pageSize: 10,
    })
    expect(doDia.entries.map((e) => e.entity)).toEqual(['Sale'])

    const segunda = await queries.list(superAdmin, { actorId: dona, page: 2, pageSize: 2 })
    expect(segunda.total).toBe(3)
    expect(segunda.entries.map((e) => e.occurredAt)).toEqual(['2026-11-30T10:00:00.000Z'])
  })

  it('a loja continua sem enxergar a trilha da outra', async () => {
    const daLojaB = await withTenant(
      sql,
      lojaB,
      (tx) => tx<{ total: number }[]>`
        SELECT count(*)::int AS total FROM audit_logs WHERE actor_id = ${dona}
      `,
    )
    expect(daLojaB[0]?.total).toBe(1)
  })
})
