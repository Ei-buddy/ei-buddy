import { randomUUID } from 'node:crypto'
import postgres, { type Sql } from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createCouponRepository } from './coupon-repository.js'
import { migrate } from './migrate.js'
import { createPartnerApplicationRepository } from './partner-application-repository.js'
import { createSubscriptionRepository } from './subscription-repository.js'
import { cnpjDeTeste, conectarComoAplicacao, type ConexaoDeAplicacao } from './test-support.js'
import { withTenant } from './tenant.js'
import { createUserDirectory } from './user-directory.js'

/**
 * A comissao do Parceiro — NR-279, ADR-0013.
 *
 * O que so o banco prova: a comissao nasce com a mensalidade, uma vez so, com o
 * percentual copiado; o estorno a tira da conta; e ninguem le a tabela alheia.
 */

const DATABASE_URL = process.env.DATABASE_URL
const MIGRATION_URL = process.env.DATABASE_MIGRATION_URL ?? DATABASE_URL

describe.skipIf(!DATABASE_URL)('comissao do Parceiro — NR-279', () => {
  let admin: Sql
  let sql: Sql
  let aplicacao: ConexaoDeAplicacao
  let superAdmin: string

  beforeAll(async () => {
    await migrate(MIGRATION_URL!)
    admin = postgres(MIGRATION_URL!, { max: 1, onnotice: () => undefined })
    aplicacao = await conectarComoAplicacao(admin, MIGRATION_URL!)
    sql = aplicacao.sql
    const [u] = await admin<{ id: string }[]>`
      INSERT INTO users (name, email) VALUES ('Super Admin', ${`${randomUUID()}@plataforma.local`})
      RETURNING id
    `
    superAdmin = u!.id
    await admin`INSERT INTO platform_admins (user_id, granted_by) VALUES (${superAdmin}, ${superAdmin})`
  }, 60_000)

  afterAll(async () => {
    await aplicacao?.encerrar()
    await admin?.end({ timeout: 5 })
  })

  async function criarLoja(prefixo: string): Promise<string> {
    const id = randomUUID()
    const cnpj = cnpjDeTeste(prefixo)
    await withTenant(
      sql,
      id,
      (tx) => tx`
        INSERT INTO companies (id, legal_name, cnpj, email, phone)
        VALUES (${id}, ${`Loja ${id.slice(0, 8)}`}, ${cnpj}, ${`c@${cnpj}.local`}, '41999990000')
      `,
    )
    return id
  }

  /** Um Parceiro (aprovado ou nao) e uma loja que entrou pelo cupom dele. */
  async function parceiroComIndicada() {
    const partners = createPartnerApplicationRepository(sql)
    const empresa = await criarLoja('4')
    const dono = await createUserDirectory(sql).createUserWithAccess({
      companyId: empresa,
      name: 'Dono',
      email: `dono-${randomUUID()}@loja.local`,
      phone: null,
      role: 'owner',
      createdAt: new Date(),
    })
    const { partnerId, couponCode } = await partners.submit({
      ownerUserId: dono.id,
      ownerCompanyId: empresa,
      pixKey: '52998224725',
      pixKeyType: 'CPF',
      message: 'Quero divulgar o Buddy.',
      couponCode: `P${randomUUID().slice(0, 8).toUpperCase()}`,
    })
    await partners.review({
      reviewedBy: superAdmin,
      partnerId,
      decision: 'approve',
      note: undefined,
    })

    const indicada = await criarLoja('5')
    await createCouponRepository(sql).recordRedemption(couponCode, indicada)
    const subscriptions = createSubscriptionRepository(sql)
    await subscriptions.startTrial({
      companyId: indicada,
      planCode: 'completo',
      trialEndsAt: new Date(),
      createdAt: new Date(),
    })
    const totais = () => partners.commissionOf(empresa)
    return { partners, empresa, partnerId, indicada, subscriptions, totais }
  }

  const mensalidade = (id: string, amountCents: number, refunded = false) => ({
    invoiceId: id,
    amountCents,
    dueDate: '2026-12-20',
    paidOn: '2026-12-19',
    refunded,
  })

  it('cada mensalidade paga rende uma comissao, e gravar de novo nao rende outra', async () => {
    const { indicada, subscriptions, totais } = await parceiroComIndicada()
    const a = `pay_${randomUUID()}`
    const b = `pay_${randomUUID()}`

    /* A primeira com o desconto do cupom, a segunda cheia: 30% de cada uma. */
    const lista = [mensalidade(a, 6230), mensalidade(b, 8900)]
    expect(
      await subscriptions.recordSettledInvoices({ companyId: indicada, invoices: lista }),
    ).toBe(2)
    expect(
      await subscriptions.recordSettledInvoices({ companyId: indicada, invoices: lista }),
    ).toBe(0)

    expect(await totais()).toMatchObject({
      referredCount: 1,
      earnedCents: 1869 + 2670,
      balanceCents: 4539,
    })
  })

  it('o estorno tira da conta, e a contestacao ganha devolve', async () => {
    const { indicada, subscriptions, totais } = await parceiroComIndicada()
    const id = `pay_${randomUUID()}`
    const grava = (refunded: boolean) =>
      subscriptions.recordSettledInvoices({
        companyId: indicada,
        invoices: [mensalidade(id, 8900, refunded)],
      })

    await grava(false)
    await grava(true)
    expect((await totais())?.earnedCents).toBe(0)
    await grava(false)
    expect((await totais())?.earnedCents).toBe(2670)
  })

  it('mudar o percentual nao reescreve o que ja foi ganho', async () => {
    const { indicada, subscriptions, totais, partnerId } = await parceiroComIndicada()
    const grava = (id: string) =>
      subscriptions.recordSettledInvoices({
        companyId: indicada,
        invoices: [mensalidade(id, 10_000)],
      })

    await grava(`pay_${randomUUID()}`)
    await admin`UPDATE partners SET commission_percent = 10 WHERE id = ${partnerId}`
    await grava(`pay_${randomUUID()}`)
    expect((await totais())?.earnedCents).toBe(3000 + 1000)
  })

  it('estorno depois do repasse deixa o saldo negativo, e o proximo repasse espera', async () => {
    const { indicada, subscriptions, partners, partnerId, totais } = await parceiroComIndicada()
    const id = `pay_${randomUUID()}`
    const grava = (refunded: boolean) =>
      subscriptions.recordSettledInvoices({
        companyId: indicada,
        invoices: [mensalidade(id, 8900, refunded)],
      })
    const repasse = (payoutId: string, amountCents: number) =>
      partners.recordPayout({
        requestedBy: superAdmin,
        partnerId,
        payoutId,
        amountCents,
        note: 'Pix de dezembro',
      })

    await grava(false)
    await expect(repasse(randomUUID(), 2671)).rejects.toMatchObject({ code: 'CONFLICT' })
    await repasse(randomUUID(), 2670)
    await grava(true)

    expect(await totais()).toMatchObject({ earnedCents: 0, paidCents: 2670, balanceCents: -2670 })
    await expect(repasse(randomUUID(), 1)).rejects.toMatchObject({ code: 'CONFLICT' })
  })

  it('dois repasses ao mesmo tempo nao passam do saldo', async () => {
    const { indicada, subscriptions, partners, partnerId, totais } = await parceiroComIndicada()
    await subscriptions.recordSettledInvoices({
      companyId: indicada,
      invoices: [mensalidade(`pay_${randomUUID()}`, 8900)],
    })
    const r = await Promise.allSettled(
      [1, 2].map(() =>
        partners.recordPayout({
          requestedBy: superAdmin,
          partnerId,
          payoutId: randomUUID(),
          amountCents: 2670,
          note: undefined,
        }),
      ),
    )
    expect(r.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect((await totais())?.balanceCents).toBe(0)
  })

  it('loja sem indicacao paga sem gerar comissao', async () => {
    const loja = await criarLoja('6')
    const subscriptions = createSubscriptionRepository(sql)
    await subscriptions.startTrial({
      companyId: loja,
      planCode: 'completo',
      trialEndsAt: new Date(),
      createdAt: new Date(),
    })
    expect(
      await subscriptions.recordSettledInvoices({
        companyId: loja,
        invoices: [mensalidade(`pay_${randomUUID()}`, 8900)],
      }),
    ).toBe(1)
    const [{ n } = { n: -1 }] = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM partner_commissions WHERE referred_company_id = ${loja}
    `
    expect(n).toBe(0)
  })

  it('as tabelas e o total de um Parceiro qualquer nao se leem pelo papel da aplicacao', async () => {
    const { partnerId, empresa } = await parceiroComIndicada()
    for (const tabela of ['partner_commissions', 'partner_payouts']) {
      expect(await withTenant(sql, empresa, (tx) => tx`SELECT * FROM ${tx(tabela)}`)).toHaveLength(
        0,
      )
    }
    await expect(sql`SELECT * FROM partner_commission_totals(${partnerId})`).rejects.toThrow(
      /permission denied/i,
    )
    await expect(
      createPartnerApplicationRepository(sql).listCommissions(randomUUID()),
    ).rejects.toThrow(/Super Admin/)
  })

  it('o reenvio troca a chave E o tipo dela', async () => {
    const partners = createPartnerApplicationRepository(sql)
    const empresa = await criarLoja('8')
    const dono = await createUserDirectory(sql).createUserWithAccess({
      companyId: empresa,
      name: 'Dono',
      email: `dono-${randomUUID()}@loja.local`,
      phone: null,
      role: 'owner',
      createdAt: new Date(),
    })
    const { partnerId } = await partners.submit({
      ownerUserId: dono.id,
      ownerCompanyId: empresa,
      pixKey: '52998224725',
      pixKeyType: 'CPF',
      message: 'Quero divulgar o Buddy.',
      couponCode: undefined,
    })
    await partners.review({ reviewedBy: superAdmin, partnerId, decision: 'reject', note: 'Chave' })
    await partners.resend({
      ownerCompanyId: empresa,
      pixKey: 'maria@loja.com.br',
      pixKeyType: 'EMAIL',
      message: 'Agora com o e-mail.',
    })
    expect(await partners.mine(empresa)).toMatchObject({
      status: 'pending',
      pixKey: 'maria@loja.com.br',
      pixKeyType: 'EMAIL',
    })
  })
})
