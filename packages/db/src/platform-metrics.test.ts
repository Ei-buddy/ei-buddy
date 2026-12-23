import { randomUUID } from 'node:crypto'
import {
  markTestCompany,
  readPlatformMetrics,
  readUsageDigest,
  type MetricPeriod,
  type NewAiTurn,
  type PlatformMetricsDeps,
} from '@na-regua/core'
import postgres, { type Sql } from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createAiTurnRepository } from './ai-turn-repository.js'
import { migrate } from './migrate.js'
import { createPlatformAdminAccess } from './platform-admin-repository.js'
import { createCompanyMetrics, createPlatformMetrics } from './platform-metrics-repository.js'
import { createCompanyRepository } from './registration-repositories.js'
import { conectarComoAplicacao, type ConexaoDeAplicacao } from './test-support.js'
import { withTenant } from './tenant.js'

/**
 * Metricas da plataforma contra o Postgres — NR-410.
 *
 * O que so o banco prova: quem le entre lojas, o que fica registrado, em que
 * dia cada fato cai e o que foi feito em sessao de Super Admin. A mesma conta a
 * mao de `core` roda aqui sobre linhas de verdade.
 *
 * Tudo que se afirma passa pelo papel COMUM; `admin` so semeia e confere. O
 * banco e compartilhado entre suites, entao a leitura e recortada as lojas
 * criadas aqui.
 */

const DATABASE_URL = process.env.DATABASE_URL
const MIGRATION_URL = process.env.DATABASE_MIGRATION_URL ?? DATABASE_URL
const TZ = 'America/Sao_Paulo'
const TODAY = new Date('2026-12-22T15:00:00.000Z')
const DECEMBER: MetricPeriod = { from: '2026-12-01', to: '2026-12-22', timeZone: TZ }

let sequence = 0
const uniqueCnpj = () =>
  `${String(Date.now()).slice(-9)}${String((sequence += 1)).padStart(5, '0')}`

describe.skipIf(!DATABASE_URL)('metricas da plataforma — NR-410', () => {
  let admin: Sql
  let sql: Sql
  let app: ConexaoDeAplicacao
  let superAdmin: string
  let owner: string
  let padaria: string
  let mercado: string
  const cnpjs: string[] = []

  async function user(name: string): Promise<string> {
    const [row] = await admin<{ id: string }[]>`
      INSERT INTO users (name, email) VALUES (${name}, ${`${randomUUID()}@teste.local`}) RETURNING id
    `
    return row!.id
  }

  async function store(name: string, createdAt: string): Promise<string> {
    const id = randomUUID()
    const cnpj = uniqueCnpj()
    cnpjs.push(cnpj)
    await admin`
      INSERT INTO companies (id, legal_name, trade_name, cnpj, email, phone, created_at)
      VALUES (${id}, ${`${name} LTDA`}, ${name}, ${cnpj}, 'dona@teste.local', '41999990000', ${createdAt})
    `
    return id
  }

  async function sell(
    companyId: string,
    at: string,
    over: { by?: string; channel?: string; status?: string } = {},
  ): Promise<void> {
    await admin`
      INSERT INTO sales (company_id, number, status, channel, gross_amount_cents,
                         net_amount_cents, created_at, created_by)
      VALUES (${companyId}, ${(sequence += 1)}, ${over.status ?? 'settled'},
              ${over.channel ?? 'app'}, 98765, 98765, ${at}, ${over.by ?? owner})
    `
  }

  const addProduct = (companyId: string, at: string, by: string) => admin`
    INSERT INTO products (company_id, description, internal_code, unit_of_measure,
                          sale_price_cents, created_at, created_by)
    VALUES (${companyId}, 'Pao', ${`P${(sequence += 1)}`}, 'un', 100, ${at}, ${by})
  `

  const visit = async (companyId: string, startedAt: string, endedAt: string | null) => {
    const [row] = await admin<{ id: string }[]>`
      INSERT INTO platform_admin_access
        (admin_user_id, target_company_id, justification, started_at, ended_at)
      VALUES (${superAdmin}, ${companyId}, 'Suporte pedido pela loja', ${startedAt}, ${endedAt})
      RETURNING id
    `
    return row!.id
  }

  const talk = (companyId: string, at: string, over: Partial<NewAiTurn> = {}) =>
    createAiTurnRepository(sql, TZ).record({
      companyId,
      actorId: owner,
      channel: 'app',
      model: 'openai/gpt-6-luna',
      steps: 1,
      inputTokens: 100,
      cachedInputTokens: 0,
      outputTokens: 10,
      costUsdMicros: 10_000,
      durationMs: 1_000,
      outcome: 'answered',
      occurredAt: new Date(at),
      ...over,
    })

  const subscribe = (companyId: string, planCode: string, at: string) =>
    withTenant(
      sql,
      companyId,
      (tx) => tx`
      INSERT INTO subscriptions (company_id, plan_code, status, created_at, updated_at)
      VALUES (${companyId}, ${planCode}, 'trial', ${at}, ${at})
    `,
    )

  const changeStatus = (companyId: string, status: string, at: string) =>
    withTenant(
      sql,
      companyId,
      (tx) => tx`UPDATE subscriptions SET status = ${status}, updated_at = ${at}`,
    )

  /** O repositorio de verdade, recortado as lojas desta suite. */
  const deps = (...companyIds: string[]): PlatformMetricsDeps => {
    const platformMetrics = createPlatformMetrics(sql)
    return {
      platformAdmin: createPlatformAdminAccess(sql),
      platformMetrics: {
        ...platformMetrics,
        readFacts: async (...args) =>
          (await platformMetrics.readFacts(...args)).filter((c) =>
            companyIds.includes(c.companyId),
          ),
      },
      metricsSettings: { timeZone: TZ, brlMicrosPerUsd: 5_400_000 },
    }
  }

  const factsOf = async (companyId: string, period = DECEMBER) => {
    const facts = await createCompanyMetrics(sql).factsOf(companyId, period)
    if (facts === undefined) throw new Error('loja nao veio')
    return facts
  }

  const readsBy = async (userId: string) =>
    admin<{ resource: string; filters: unknown }[]>`
      SELECT resource, filters FROM platform_admin_reads
       WHERE admin_user_id = ${userId} ORDER BY read_at
    `

  beforeAll(async () => {
    await migrate(MIGRATION_URL!)
    admin = postgres(MIGRATION_URL!, { max: 1, onnotice: () => undefined })
    app = await conectarComoAplicacao(admin, MIGRATION_URL!)
    sql = app.sql

    superAdmin = await user('Pessoa do Suporte')
    owner = await user('Pessoa Dona')
    await admin`INSERT INTO platform_admins (user_id, granted_by) VALUES (${superAdmin}, ${superAdmin})`

    padaria = await store('Padaria', '2026-11-01T15:00:00Z')
    mercado = await store('Mercado', '2026-11-10T15:00:00Z')

    /* ---- Padaria ---- */
    await sell(padaria, '2026-11-01T15:10:00Z')
    /* 30/11 as 23h30 em Brasilia, e 01/12 a meia-noite em ponto. */
    await sell(padaria, '2026-12-01T02:30:00Z')
    await sell(padaria, '2026-12-01T03:00:00Z', { channel: 'whatsapp' })
    await sell(padaria, '2026-12-08T15:00:00Z', { channel: 'whatsapp' })
    await sell(padaria, '2026-12-08T16:00:00Z', { status: 'returned' })
    /* Historico importado, com data de antes da conta. */
    await sell(padaria, '2026-10-20T15:00:00Z')
    /* O suporte vendeu de dentro da loja, para testar. */
    await visit(padaria, '2026-12-09T12:00:00Z', '2026-12-09T13:00:00Z')
    await sell(padaria, '2026-12-09T12:30:00Z', { by: superAdmin })
    await addProduct(padaria, '2026-11-02T15:00:00Z', owner)
    await subscribe(padaria, 'completo', '2026-11-01T15:00:00Z')
    await changeStatus(padaria, 'active', '2026-11-15T15:00:00Z')

    /* 30/11 as 23h59 fica em novembro. */
    await talk(padaria, '2026-12-01T02:59:59Z', { costUsdMicros: 777 })
    await talk(padaria, '2026-12-01T03:00:00Z', { outcome: 'recorded' })
    await talk(padaria, '2026-12-22T15:00:00Z', { outcome: 'corrected', costUsdMicros: null })
    await talk(padaria, '2026-12-09T12:30:00Z', { actorId: superAdmin })

    /* ---- Mercado ---- */
    await sell(mercado, '2026-12-10T15:00:00Z')
    await subscribe(mercado, 'sem-nota', '2026-11-10T15:00:00Z')
    await changeStatus(mercado, 'active', '2026-11-20T15:00:00Z')
    await changeStatus(mercado, 'restricted', '2026-12-05T15:00:00Z')
    await changeStatus(mercado, 'active', '2026-12-07T15:00:00Z')
  }, 60_000)

  afterAll(async () => {
    await app?.encerrar()
    await admin?.end({ timeout: 5 })
  })

  it('M1 a M7 batem com a conta a mao', async () => {
    const { metrics } = await readPlatformMetrics(
      deps(padaria, mercado),
      superAdmin,
      { stores: 'real' },
      TODAY,
    )
    expect(
      metrics.map((m) => [
        m.id,
        m.status === 'ok' ? m.value : m.reason,
        m.numerator,
        m.denominator,
      ]),
    ).toEqual([
      /* Padaria vendeu no 30o dia (30/11). Mercado, janela de 03 a 09/12, nao. */
      ['M1', 1 / 2, 1, 2],
      /* Dezembro: Padaria 2 pelo WhatsApp; Mercado 1 pelo app. */
      ['M2', 2 / 3, 2, 3],
      /* 10 minutos e 30 dias: (600 + 2.592.000) / 2. */
      ['M3', 1_296_300, 2, 2],
      /* 30/11 a 06/12: Padaria 2. 07 a 13/12: Padaria 1, Mercado 1. */
      ['M4', 4 / 3, 4, 3],
      /* Da loja em dezembro: uma venda lancada e uma corrigida. */
      ['M5', 1 / 2, 1, 2],
      /* As duas pagavam em 01/12; o Mercado foi bloqueado em 05/12 e voltou. */
      ['M6', 1 / 2, 1, 2],
      /* US$ 0,01 x 5,40, sobre 89 + 69. */
      ['M7', 54_000 / 158_000_000, 54_000, 158_000_000],
    ])
  })

  it('o custo inclui o que o suporte gastou, a parte, e conta o turno sem preco', async () => {
    const { aiUsage } = await readPlatformMetrics(
      deps(padaria),
      superAdmin,
      { stores: 'real' },
      TODAY,
    )
    expect(aiUsage.total).toEqual({
      turns: 3,
      inputTokens: 300,
      outputTokens: 30,
      averageDurationMs: 1_000,
      costUsdMicros: 20_000,
      unpricedTurns: 1,
    })
    expect(aiUsage.platformAdminTotal).toMatchObject({ turns: 1, costUsdMicros: 10_000 })
  })

  it('a virada do dia e do mes segue o fuso pedido', async () => {
    const days = async (timeZone: string) =>
      (await factsOf(padaria, { ...DECEMBER, timeZone })).sales
        .filter((s) => s.firstAt.toISOString() === '2026-12-01T02:30:00.000Z')
        .map((s) => s.day)
    expect(await days(TZ)).toEqual(['2026-11-30'])
    expect(await days('UTC')).toEqual(['2026-12-01'])

    const november = await factsOf(padaria, { from: '2026-11-01', to: '2026-11-30', timeZone: TZ })
    expect(november.aiTurns.map((t) => [t.turns, t.costUsdMicros])).toEqual([[1, 777]])
  })

  it('a saida nao registrada vale ate a sessao acabar, ou por 12 horas', async () => {
    const loja = await store('Visitada', '2026-11-01T15:00:00Z')
    /* Sem fim e sem sessao no banco: das 12h as 24h. */
    await visit(loja, '2026-12-10T12:00:00Z', null)
    await sell(loja, '2026-12-10T23:59:00Z', { by: superAdmin })
    /* Depois disso, e a pessoa usando a loja da qual tambem e dona. */
    await sell(loja, '2026-12-11T00:01:00Z', { by: superAdmin })
    /* Outra pessoa, durante a visita. */
    await sell(loja, '2026-12-10T13:00:00Z', { by: owner })
    /* Pelo WhatsApp nao ha sessao: e da pessoa. */
    await sell(loja, '2026-12-10T13:00:00Z', { by: superAdmin, channel: 'whatsapp' })

    /* Com a sessao encerrada uma hora depois. */
    const access = await visit(loja, '2026-12-12T12:00:00Z', null)
    await admin`
      INSERT INTO sessions (user_id, token_hash, active_company_id, role,
                            admin_access_id, expires_at, revoked_at)
      VALUES (${superAdmin}, ${randomUUID()}, ${loja}, 'owner', ${access},
              '2026-12-13T00:00:00Z', '2026-12-12T13:00:00Z')
    `
    await sell(loja, '2026-12-12T12:59:00Z', { by: superAdmin })
    await sell(loja, '2026-12-12T13:01:00Z', { by: superAdmin })

    const { sales } = await factsOf(loja)
    /* Uma linha por dia e canal, com a hora da primeira e quantas foram. As
       00h01 de 11/12 em UTC ainda sao dia 10 na loja: somam com as 13h. */
    const groups = (isByPlatformAdmin: boolean) =>
      sales
        .filter((s) => s.isByPlatformAdmin === isByPlatformAdmin)
        .map((s) => `${s.firstAt.toISOString().slice(5, 16)} ${s.channel} ${s.count}`)
        .toSorted()
    expect(groups(true)).toEqual(['12-10T23:59 app 1', '12-12T12:59 app 1'])
    expect(groups(false)).toEqual([
      '12-10T13:00 app 2',
      '12-10T13:00 whatsapp 1',
      '12-12T13:01 app 1',
    ])
  })

  it('turno de autor que nao e uuid e gravado do mesmo jeito', async () => {
    const loja = await store('Estudio', '2026-11-01T15:00:00Z')
    await talk(loja, '2026-12-10T13:00:00Z', { actorId: 'studio' })
    expect((await factsOf(loja)).aiTurns).toMatchObject([{ turns: 1, isByPlatformAdmin: false }])
  })

  it('a data do cadastro completo e a da primeira vez, e nao se move', async () => {
    const companies = createCompanyRepository(sql)
    const { id } = await companies.create({
      legalName: 'Nova LTDA',
      cnpj: uniqueCnpj(),
      email: 'nova@teste.local',
      phone: '41999990000',
      createdAt: new Date('2026-12-01T12:00:00Z'),
    })
    expect((await factsOf(id)).dataCompletedAt).toBeNull()

    const address = {
      zipCode: '80010000',
      street: 'Rua XV',
      number: '100',
      district: 'Centro',
      city: 'Curitiba',
      state: 'PR',
    } as const
    await companies.update(id, { address })
    const completedAt = (await factsOf(id)).dataCompletedAt
    expect(completedAt).toBeInstanceOf(Date)

    await companies.update(id, { phone: '41999991111' })
    expect((await factsOf(id)).dataCompletedAt).toEqual(completedAt)

    const complete = await companies.create({
      legalName: 'Completa LTDA',
      cnpj: uniqueCnpj(),
      email: 'completa@teste.local',
      phone: '41999990000',
      address,
      createdAt: new Date('2026-12-01T12:00:00Z'),
    })
    expect((await factsOf(complete.id)).dataCompletedAt).toEqual(new Date('2026-12-01T12:00:00Z'))
  })

  it('a troca de situacao fica no historico, e regravar a mesma nao duplica', async () => {
    await changeStatus(mercado, 'active', '2026-12-08T15:00:00Z')
    const { subscription } = await factsOf(mercado)
    expect(
      subscription?.statusChanges.map((c) => [c.status, c.changedAt.toISOString().slice(0, 10)]),
    ).toEqual([
      ['trial', '2026-11-10'],
      ['active', '2026-11-20'],
      ['restricted', '2026-12-05'],
      ['active', '2026-12-07'],
    ])
  })

  it('o que sai nao leva documento, contato, nome de pessoa nem valor de venda', async () => {
    const output = JSON.stringify(
      await readPlatformMetrics(deps(padaria, mercado), superAdmin, { stores: 'real' }, TODAY),
    )
    expect(output).toContain('Padaria')
    for (const secret of [...cnpjs, '41999990000', 'dona@teste.local', 'Pessoa Dona', '98765']) {
      expect(output).not.toContain(secret)
    }
  })

  describe('quem le e quem marca', () => {
    it('a leitura fica registrada, com o filtro usado', async () => {
      const reader = await user('Outra do Suporte')
      await admin`INSERT INTO platform_admins (user_id, granted_by) VALUES (${reader}, ${superAdmin})`
      await readPlatformMetrics(deps(padaria), reader, { stores: 'test', month: '2026-11' }, TODAY)
      expect([...(await readsBy(reader))]).toEqual([
        {
          resource: 'platform_metrics',
          filters: { from: '2026-11-01', to: '2026-11-30', stores: 'test' },
        },
      ])
    })

    it('quem nao e Super Admin nao le nem chamando a funcao direto', async () => {
      await expect(
        createPlatformMetrics(sql).readFacts(owner, { ...DECEMBER, stores: 'real' }),
      ).rejects.toThrow(/Somente Super Admin/)
      expect(await readsBy(owner)).toHaveLength(0)

      /* A funcao de baixo nao confere quem pede: quem protege e a RLS. */
      await expect(
        sql`SELECT * FROM company_metric_facts(NULL, ${TZ}, '2026-12-01', '2026-12-22')`,
      ).rejects.toThrow()
      const seen = await withTenant(
        sql,
        mercado,
        (tx) => tx<{ company_id: string }[]>`
          SELECT company_id FROM company_metric_facts(NULL, ${TZ}, '2026-12-01', '2026-12-22')
        `,
      )
      expect(seen.map((r) => r.company_id)).toEqual([mercado])
    })

    it('marcar e desmarcar separa a loja e fica na trilha dela, uma vez por mudanca', async () => {
      const loja = await store('Do time', '2026-11-01T15:00:00Z')
      const names = async (stores: 'real' | 'test') =>
        (await readPlatformMetrics(deps(loja, padaria), superAdmin, { stores }, TODAY)).funnel.map(
          (f) => f.companyName,
        )

      await markTestCompany(deps(), superAdmin, loja, true)
      await markTestCompany(deps(), superAdmin, loja, true)
      expect(await names('real')).toEqual(['Padaria'])
      expect(await names('test')).toEqual(['Do time'])

      await markTestCompany(deps(), superAdmin, loja, false)
      expect((await names('real')).toSorted()).toEqual(['Do time', 'Padaria'])

      const trail = await withTenant(
        sql,
        loja,
        (tx) => tx<Record<string, unknown>[]>`
          SELECT entity, entity_id, action, actor_id, before, after FROM audit_logs
           ORDER BY occurred_at
        `,
      )
      const entry = { entity: 'Company', entity_id: loja, action: 'updated', actor_id: superAdmin }
      expect([...trail]).toEqual([
        { ...entry, before: { isTest: false }, after: { isTest: true } },
        { ...entry, before: { isTest: true }, after: { isTest: false } },
      ])
    })

    it('a dona nao marca a propria loja, nem pela funcao nem pela tabela', async () => {
      await expect(
        createPlatformMetrics(sql).markTestCompany(owner, padaria, true),
      ).rejects.toThrow(/Somente Super Admin/)
      await expect(
        withTenant(
          sql,
          padaria,
          (tx) => tx`
            INSERT INTO platform_test_companies (target_company_id, is_test, marked_by)
            VALUES (${padaria}, true, ${owner})
          `,
        ),
      ).rejects.toThrow(/row-level security/)
      expect((await factsOf(padaria)).isTest).toBe(false)
    })

    it('a loja le so sobre si mesma, inclusive depois de uma leitura de todas', async () => {
      const readAs = (contextId: string, targetId: string) =>
        withTenant(sql, contextId, async (tx) => {
          const [test] = await tx`SELECT platform_company_is_test(${targetId}) AS is_test`
          const windows = await tx`SELECT * FROM platform_admin_windows(${targetId})`
          return { isTest: test!.is_test as boolean, windows: windows.length }
        })
      const loja = await store('Visitada', '2026-11-01T15:00:00Z')
      await visit(loja, '2026-12-02T12:00:00Z', '2026-12-02T13:00:00Z')

      expect(await readAs(loja, loja)).toEqual({ isTest: false, windows: 1 })
      await expect(readAs(mercado, loja)).rejects.toThrow(/outra loja/)
      for (const read of [
        sql`SELECT platform_company_is_test(${loja})`,
        sql`SELECT * FROM platform_admin_windows(${loja})`,
      ]) {
        await expect(read).rejects.toThrow(/app.company_id/)
      }

      /* O alcance de todas as lojas termina com a funcao, e nao com a transacao. */
      await expect(
        withTenant(sql, mercado, async (tx) => {
          await tx`
            SELECT * FROM platform_metrics_facts(${superAdmin}, ${TZ}, '2026-12-01', '2026-12-22', '{}')
          `
          return tx`SELECT * FROM platform_admin_windows(${loja})`
        }),
      ).rejects.toThrow(/outra loja/)
    })

    it('loja que nao existe e dita como tal', async () => {
      expect(await createPlatformMetrics(sql).markTestCompany(superAdmin, randomUUID(), true)).toBe(
        'not_found',
      )
    })
  })

  it('a rotina do resumo le o intervalo sem Super Admin, uma loja por vez', async () => {
    const digest = await readUsageDigest(
      {
        companyMetrics: createCompanyMetrics(sql),
        listCompanyIds: async () => [padaria, mercado],
        timeZone: TZ,
      },
      { from: '2026-12-07', to: '2026-12-13', minDaysStalled: 3 },
      TODAY,
    )
    /* Na semana so houve o turno do suporte, que a fatura cobra igual. */
    expect(digest.aiUsageByCompany).toEqual([{ companyId: padaria, usage: digest.aiUsage }])
    expect(digest.aiUsage).toMatchObject({ turns: 1, costUsdMicros: 10_000, unpricedTurns: 0 })
    /* A Padaria concluiu o funil. O Mercado vendeu em 10/12 e nunca mais: a
       segunda semana dele comecou em 17/12. */
    expect(digest.stalledCompanies).toEqual([
      { companyId: mercado, step: 'second_week_sale', daysStalled: 5 },
    ])
  })
})
