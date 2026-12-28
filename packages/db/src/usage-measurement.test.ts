import { randomUUID } from 'node:crypto'
import {
  readUsageMeasurement,
  setUsageMeasurement,
  type UsageMeasurementDeps,
} from '@na-regua/core'
import postgres, { type Sql } from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { migrate } from './migrate.js'
import { createPlatformAdminAccess } from './platform-admin-repository.js'
import { withTenant } from './tenant.js'
import { cnpjDeTeste, conectarComoAplicacao, type ConexaoDeAplicacao } from './test-support.js'
import {
  createUsageMeasurement,
  createUsageMeasurementSwitch,
} from './usage-measurement-repository.js'

/**
 * Quem pode ser medido, contra o Postgres — NR-412.
 *
 * O que se afirma passa pelo papel COMUM; `admin` so semeia.
 */

const DATABASE_URL = process.env.DATABASE_URL
const MIGRATION_URL = process.env.DATABASE_MIGRATION_URL ?? DATABASE_URL
const NOW = new Date('2026-12-22T15:00:00.000Z')

describe.skipIf(!DATABASE_URL)('medicao de uso — NR-412', () => {
  let admin: Sql
  let app: ConexaoDeAplicacao
  let superAdmin: string
  let owner: string
  let bakery: string
  let market: string

  async function user(name: string): Promise<string> {
    const [row] = await admin<{ id: string }[]>`
      INSERT INTO users (name, email) VALUES (${name}, ${`${randomUUID()}@teste.local`}) RETURNING id
    `
    return row!.id
  }

  async function store(name: string, cnpjPrefix: string): Promise<string> {
    const [row] = await admin<{ id: string }[]>`
      INSERT INTO companies (legal_name, cnpj, email, phone)
      VALUES (${name}, ${cnpjDeTeste(cnpjPrefix)}, 'dona@teste.local', '41999990000')
      RETURNING id
    `
    return row!.id
  }

  const isMeasured = (companyId: string, userId: string | null = owner, at = NOW) =>
    createUsageMeasurement(app.sql).isMeasured({ companyId, userId }, at)

  const deps = (): UsageMeasurementDeps => ({
    platformAdmin: createPlatformAdminAccess(app.sql),
    usageMeasurementSwitch: createUsageMeasurementSwitch(app.sql),
  })

  beforeAll(async () => {
    await migrate(MIGRATION_URL!)
    admin = postgres(MIGRATION_URL!, { max: 1, onnotice: () => undefined })
    app = await conectarComoAplicacao(admin, MIGRATION_URL!)
    superAdmin = await user('Pessoa do Suporte')
    owner = await user('Pessoa Dona')
    await admin`INSERT INTO platform_admins (user_id, granted_by) VALUES (${superAdmin}, ${superAdmin})`
    bakery = await store('Padaria', '7')
    market = await store('Mercado', '8')
  }, 60_000)

  afterAll(async () => {
    await app?.encerrar()
    await admin?.end({ timeout: 5 })
  })

  it('mede quem nunca pediu nada, com ou sem pessoa', async () => {
    expect(await isMeasured(market)).toBe(true)
    expect(await isMeasured(market, null)).toBe(true)
    expect(await readUsageMeasurement(deps(), superAdmin, market)).toEqual({ isMeasured: true })
  })

  it('o pedido vale so para a loja que pediu, volta atras, e fica na trilha dela', async () => {
    await setUsageMeasurement(deps(), superAdmin, bakery, false)
    await setUsageMeasurement(deps(), superAdmin, bakery, false)

    expect(await isMeasured(bakery)).toBe(false)
    expect(await isMeasured(bakery, null)).toBe(false)
    expect(await isMeasured(market)).toBe(true)
    expect(await readUsageMeasurement(deps(), superAdmin, bakery)).toEqual({ isMeasured: false })

    await setUsageMeasurement(deps(), superAdmin, bakery, true)
    expect(await isMeasured(bakery)).toBe(true)

    const trail = await withTenant(
      app.sql,
      bakery,
      (tx) => tx<Record<string, unknown>[]>`
        SELECT entity, entity_id, action, actor_id, before, after FROM audit_logs ORDER BY occurred_at
      `,
    )
    const entry = { entity: 'Company', entity_id: bakery, action: 'updated', actor_id: superAdmin }
    expect([...trail]).toEqual([
      { ...entry, before: { isUsageMeasured: true }, after: { isUsageMeasured: false } },
      { ...entry, before: { isUsageMeasured: false }, after: { isUsageMeasured: true } },
    ])
  })

  it('o Super Admin dentro da loja nao e uso dela, e a dona no mesmo horario e', async () => {
    await admin`
      INSERT INTO platform_admin_access
        (admin_user_id, target_company_id, justification, started_at, ended_at)
      VALUES (${superAdmin}, ${market}, 'Suporte pedido pela loja',
              '2026-12-22T14:00:00Z', '2026-12-22T16:00:00Z')
    `

    expect(await isMeasured(market, superAdmin)).toBe(false)
    expect(await isMeasured(market, superAdmin, new Date('2026-12-22T17:00:00Z'))).toBe(true)
    expect(await isMeasured(market, owner)).toBe(true)
  })

  it('loja encerrada, desativada ou inexistente nao e medida', async () => {
    const closed = await store('Fechada', '9')
    await admin`UPDATE companies SET deleted_at = now() WHERE id = ${closed}`
    const inactive = await store('Desativada', '6')
    await admin`UPDATE companies SET is_active = false WHERE id = ${inactive}`

    expect(await isMeasured(closed)).toBe(false)
    expect(await isMeasured(inactive)).toBe(false)
    expect(await isMeasured(randomUUID())).toBe(false)
  })

  it('so Super Admin ve e muda, e loja que nao existe e dita como tal', async () => {
    const forbidden = { code: 'FORBIDDEN' }
    await expect(setUsageMeasurement(deps(), owner, bakery, false)).rejects.toMatchObject(forbidden)
    await expect(readUsageMeasurement(deps(), owner, bakery)).rejects.toMatchObject(forbidden)
    /* A mesma recusa no banco, para quem chamasse a funcao direto. */
    const direct = createUsageMeasurementSwitch(app.sql)
    await expect(direct.set(owner, bakery, false)).rejects.toThrow(/Somente Super Admin/)
    await expect(direct.read(owner, bakery)).rejects.toThrow(/Somente Super Admin/)

    const notFound = { code: 'NOT_FOUND' }
    await expect(
      setUsageMeasurement(deps(), superAdmin, randomUUID(), false),
    ).rejects.toMatchObject(notFound)
    await expect(readUsageMeasurement(deps(), superAdmin, randomUUID())).rejects.toMatchObject(
      notFound,
    )
  })

  it('a loja nao alcanca a tabela do pedido', async () => {
    await expect(
      withTenant(
        app.sql,
        bakery,
        (tx) => tx`
          INSERT INTO platform_usage_opt_outs (target_company_id, is_measured, changed_by)
          VALUES (${bakery}, false, ${owner})
        `,
      ),
    ).rejects.toThrow(/row-level security/)
  })
})
