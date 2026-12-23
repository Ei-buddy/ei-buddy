import { randomUUID } from 'node:crypto'
import postgres, { type Sql } from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { migrate } from './migrate.js'
import { withTenant } from './tenant.js'
import { cnpjDeTeste, conectarComoAplicacao, type ConexaoDeAplicacao } from './test-support.js'
import { createUsageEventDeletionLog } from './usage-event-deletion-repository.js'

/**
 * O pedido para apagar os eventos de uso, contra o Postgres — NR-416.
 *
 * O que se afirma passa pelo papel COMUM; `admin` so semeia.
 */

const DATABASE_URL = process.env.DATABASE_URL
const MIGRATION_URL = process.env.DATABASE_MIGRATION_URL ?? DATABASE_URL

describe.skipIf(!DATABASE_URL)('pedido para apagar os eventos de uso — NR-416', () => {
  let admin: Sql
  let app: ConexaoDeAplicacao
  let superAdmin: string
  let owner: string
  let closed: string
  let otherClosed: string
  let open: string
  let inactive: string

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

  const log = () => createUsageEventDeletionLog(app.sql)

  const trailOf = (companyId: string) =>
    withTenant(
      app.sql,
      companyId,
      (tx) => tx<Record<string, unknown>[]>`
        SELECT entity, entity_id, action, actor_id, before, after
          FROM audit_logs ORDER BY occurred_at
      `,
    )

  beforeAll(async () => {
    await migrate(MIGRATION_URL!)
    admin = postgres(MIGRATION_URL!, { max: 1, onnotice: () => undefined })
    app = await conectarComoAplicacao(admin, MIGRATION_URL!)
    superAdmin = await user('Pessoa do Suporte')
    owner = await user('Pessoa Dona')
    await admin`INSERT INTO platform_admins (user_id, granted_by) VALUES (${superAdmin}, ${superAdmin})`
    closed = await store('Padaria', '7')
    otherClosed = await store('Mercado', '8')
    open = await store('Aberta', '9')
    inactive = await store('Desativada', '6')
    await admin`UPDATE companies SET deleted_at = now() WHERE id IN (${closed}, ${otherClosed})`
    await admin`UPDATE companies SET is_active = false WHERE id = ${inactive}`
  }, 60_000)

  afterAll(async () => {
    await app?.encerrar()
    await admin?.end({ timeout: 5 })
  })

  it('lista so a loja encerrada; a desativada pode voltar e fica de fora', async () => {
    const ids = (await log().listClosed(superAdmin)).map((a) => a.companyId)
    expect(ids).toEqual(expect.arrayContaining([closed, otherClosed]))
    expect(ids).not.toContain(open)
    expect(ids).not.toContain(inactive)

    expect(await log().find(superAdmin, open)).toMatchObject({ closedAt: null })
    expect(await log().find(superAdmin, randomUUID())).toBeUndefined()
  })

  it('guarda a falha e a repeticao na trilha da loja, com quem pediu, e nada na vizinha', async () => {
    const profileId = randomUUID()
    await log().start(superAdmin, closed)
    await log().finish(superAdmin, closed, { status: 'failed', failure: 'unavailable', profileId })
    expect(await log().find(superAdmin, closed)).toMatchObject({
      companyName: 'Padaria',
      closedAt: expect.any(Date),
      deletion: {
        status: 'failed',
        failure: 'unavailable',
        profileId,
        requestedBy: 'Pessoa do Suporte',
        requestedAt: expect.any(Date),
      },
    })

    await log().start(superAdmin, closed)
    await log().finish(superAdmin, closed, { status: 'queued' })
    await log().finish(superAdmin, closed, { status: 'completed' })
    expect((await log().find(superAdmin, closed))?.deletion).toMatchObject({
      status: 'completed',
      failure: null,
      /* O perfil da primeira tentativa continua conhecido. */
      profileId,
      completedAt: expect.any(Date),
    })

    const entry = { entity: 'Company', entity_id: closed, action: 'updated', actor_id: superAdmin }
    const steps = [null, 'requested', 'failed', 'requested', 'queued', 'completed']
    expect([...(await trailOf(closed))]).toEqual(
      steps.slice(1).map((step, index) => ({
        ...entry,
        before: { usageEventDeletion: steps[index] },
        after: {
          usageEventDeletion: step,
          ...(step === 'failed' ? { failure: 'unavailable' } : {}),
        },
      })),
    )
    expect(await trailOf(otherClosed)).toHaveLength(0)
    expect((await log().find(superAdmin, otherClosed))?.deletion).toBeNull()
  })

  it('o banco recusa quem nao e Super Admin, mesmo direto na funcao', async () => {
    const refusal = /Somente Super Admin/
    await expect(log().listClosed(owner)).rejects.toThrow(refusal)
    await expect(log().find(owner, closed)).rejects.toThrow(refusal)
    await expect(log().start(owner, closed)).rejects.toThrow(refusal)
    await expect(log().finish(owner, closed, { status: 'queued' })).rejects.toThrow(refusal)
  })

  it('e recusa apagar de loja que nao encerrou', async () => {
    for (const id of [open, inactive, randomUUID()]) {
      await expect(log().start(superAdmin, id)).rejects.toThrow(/loja encerrada/)
    }
  })

  it('a loja nao alcanca a tabela do pedido', async () => {
    await expect(
      withTenant(
        app.sql,
        otherClosed,
        (tx) => tx`
          INSERT INTO platform_usage_event_deletions (target_company_id, status, requested_by)
          VALUES (${otherClosed}, 'completed', ${owner})
        `,
      ),
    ).rejects.toThrow(/row-level security/)
  })
})
