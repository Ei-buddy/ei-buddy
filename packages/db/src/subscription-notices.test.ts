import { randomUUID } from 'node:crypto'
import postgres, { type Sql } from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { migrate } from './migrate.js'
import { createSubscriptionNotices } from './subscription-notices-repository.js'
import { withTenant } from './tenant.js'
import { cnpjDeTeste, conectarComoAplicacao, type ConexaoDeAplicacao } from './test-support.js'

/**
 * Avisos da mensalidade no banco — RF-111, RF-116, NR-262.
 *
 * O que o SQL pode errar: avisar os donos da loja ERRADA, avisar quem saiu, e
 * esquecer que ja avisou. Pelo papel comum, com RLS valendo.
 */
const DATABASE_URL = process.env.DATABASE_URL
const MIGRATION_URL = process.env.DATABASE_MIGRATION_URL ?? DATABASE_URL

describe.skipIf(!DATABASE_URL)('avisos da mensalidade — NR-262', () => {
  let admin: Sql
  let aplicacao: ConexaoDeAplicacao
  let empresaA: string
  let empresaB: string

  async function criarEmpresa(prefixo: string, nome: string): Promise<string> {
    const id = randomUUID()
    const cnpj = cnpjDeTeste(prefixo)
    await withTenant(
      aplicacao.sql,
      id,
      (tx) => tx`
        INSERT INTO companies (id, legal_name, trade_name, cnpj, email, phone)
        VALUES (${id}, ${`${nome} LTDA`}, ${nome}, ${cnpj}, ${`contato@${cnpj}.local`}, '41999990000')
      `,
    )
    return id
  }

  async function criarPessoa(
    companyId: string,
    nome: string,
    over: { papel?: string; vinculo?: boolean; conta?: boolean } = {},
  ): Promise<string> {
    const id = randomUUID()
    const email = `${id}@avisos.local`
    await admin`
      INSERT INTO users (id, name, email, is_active)
      VALUES (${id}, ${nome}, ${email}, ${over.conta ?? true})
    `
    await admin`
      INSERT INTO company_users (company_id, user_id, role, is_active)
      VALUES (${companyId}, ${id}, ${over.papel ?? 'owner'}, ${over.vinculo ?? true})
    `
    return email
  }

  beforeAll(async () => {
    const r = await migrate(MIGRATION_URL!)
    expect([...r.aplicadas, ...r.jaEstavam]).toContain('0057_avisos_da_mensalidade')
    admin = postgres(DATABASE_URL!, { max: 3, onnotice: () => {} })
    aplicacao = await conectarComoAplicacao(admin, DATABASE_URL!)
    empresaA = await criarEmpresa('3', 'Mercearia Aviso A')
    empresaB = await criarEmpresa('4', 'Mercearia Aviso B')
  }, 60_000)

  afterAll(async () => {
    await aplicacao?.encerrar()
    await admin?.end()
  })

  it('avisa so os donos ATIVOS, e so os desta loja', async () => {
    const dona = await criarPessoa(empresaA, 'Marta')
    const socio = await criarPessoa(empresaA, 'Rui')
    await criarPessoa(empresaA, 'Vendedora', { papel: 'staff' })
    await criarPessoa(empresaA, 'Ex-socio', { vinculo: false })
    await criarPessoa(empresaA, 'Conta desativada', { conta: false })
    await criarPessoa(empresaB, 'Dono da outra')

    const r = await createSubscriptionNotices(aplicacao.sql).destinatarios(empresaA)

    expect(r.loja).toBe('Mercearia Aviso A')
    expect(r.donos.map((d) => d.email).sort()).toEqual([dona, socio].sort())
  })

  it('lembra do que avisou, por assunto; a fatura do mes seguinte avisa de novo', async () => {
    const avisos = createSubscriptionNotices(aplicacao.sql)
    const aviso = { companyId: empresaA, kind: 'invoice_due', reference: '2027-01-06' } as const

    expect(await avisos.jaAvisou(aviso)).toBe(false)
    await avisos.registrar({ ...aviso, sentAt: new Date() })
    /* Duas varreduras no mesmo dia: a segunda nao e erro. */
    await avisos.registrar({ ...aviso, sentAt: new Date() })

    expect(await avisos.jaAvisou(aviso)).toBe(true)
    expect(await avisos.jaAvisou({ ...aviso, reference: '2027-02-06' })).toBe(false)
    expect(await avisos.jaAvisou({ ...aviso, kind: 'overdue' })).toBe(false)
  })

  it('o aviso de uma loja nao conta para outra', async () => {
    const avisos = createSubscriptionNotices(aplicacao.sql)
    const reference = '2027-03-06'
    await avisos.registrar({
      companyId: empresaA,
      kind: 'restricted',
      reference,
      sentAt: new Date(),
    })
    expect(await avisos.jaAvisou({ companyId: empresaB, kind: 'restricted', reference })).toBe(
      false,
    )
  })
})
