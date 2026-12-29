import { randomUUID } from 'node:crypto'
import postgres, { type Sql } from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { migrate } from './migrate.js'
import { createPolicyNoticeViews } from './policy-notice-repository.js'
import { conectarComoAplicacao, type ConexaoDeAplicacao } from './test-support.js'

/**
 * Quem viu o aviso de mudanca da politica — NR-415, migration 0069.
 *
 * Com o papel da APLICACAO: superusuario ignora RLS e nao provaria nada.
 */

const DATABASE_URL = process.env.DATABASE_URL
const MIGRATION_URL = process.env.DATABASE_MIGRATION_URL ?? DATABASE_URL

describe.skipIf(!DATABASE_URL)('aviso de mudanca da politica — NR-415', () => {
  let admin: Sql
  let app: ConexaoDeAplicacao

  beforeAll(async () => {
    admin = postgres(MIGRATION_URL!, { max: 1, onnotice: () => undefined })
    await migrate(MIGRATION_URL!)
    app = await conectarComoAplicacao(admin, MIGRATION_URL!)
  }, 30_000)

  afterAll(async () => {
    await app?.encerrar()
    await admin?.end({ timeout: 5 })
  })

  async function user(): Promise<string> {
    const [row] = await admin<{ id: string }[]>`
      INSERT INTO users (name, email)
      VALUES ('Pessoa de Teste', ${`policy-${randomUUID()}@teste.local`})
      RETURNING id
    `
    return row!.id
  }

  const viewsOf = (userId: string) => admin<{ policy_version: string; seen_at: Date }[]>`
    SELECT policy_version, seen_at FROM policy_notice_views
     WHERE user_id = ${userId}::uuid ORDER BY policy_version
  `

  it('guarda quem viu, qual versao e quando', async () => {
    const views = createPolicyNoticeViews(app.sql)
    const [ana, bia] = [await user(), await user()]
    expect(await views.hasSeen(ana, '2099-01-15')).toBe(false)

    await views.record(ana, '2099-01-15')

    expect(await views.hasSeen(ana, '2099-01-15')).toBe(true)
    /* Nem pela outra pessoa, nem pela versao seguinte. */
    expect(await views.hasSeen(bia, '2099-01-15')).toBe(false)
    expect(await views.hasSeen(ana, '2099-06-01')).toBe(false)
    expect(await viewsOf(ana)).toEqual([
      { policy_version: '2099-01-15', seen_at: expect.any(Date) },
    ])
  })

  it('dois toques ao mesmo tempo deixam uma linha, e repetir nao muda a data', async () => {
    const views = createPolicyNoticeViews(app.sql)
    const ana = await user()

    await Promise.all([views.record(ana, '2099-01-15'), views.record(ana, '2099-01-15')])
    const [first] = await viewsOf(ana)
    await views.record(ana, '2099-01-15')

    expect(await viewsOf(ana)).toEqual([first])
  })

  it('a aplicacao nao le nem escreve na tabela por fora das funcoes', async () => {
    const ana = await user()
    await createPolicyNoticeViews(app.sql).record(ana, '2099-01-15')

    expect(await app.sql`SELECT * FROM policy_notice_views`).toHaveLength(0)
    await expect(
      app.sql`INSERT INTO policy_notice_views (user_id, policy_version) VALUES (${ana}, '2099-06-01')`,
    ).rejects.toThrow(/row-level security/)
  })
})
