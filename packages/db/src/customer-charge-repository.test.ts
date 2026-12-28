import { randomUUID } from 'node:crypto'
import { referenciaDaCobranca } from '@na-regua/core'
import postgres, { type Sql } from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createCustomerChargeRepository } from './customer-charge-repository.js'
import { migrate } from './migrate.js'
import { withTenant } from './tenant.js'
import { cnpjDeTeste, conectarComoAplicacao, type ConexaoDeAplicacao } from './test-support.js'

/**
 * A cobranca existe antes do link — NR-439, TRI-009.
 *
 * O provedor pode criar o link e a resposta se perder. O que o banco garante aqui e
 * que a referencia ja leva aos titulos, com ou sem o link gravado.
 */
const DATABASE_URL = process.env.DATABASE_URL
const MIGRATION_URL = process.env.DATABASE_MIGRATION_URL ?? DATABASE_URL

describe.skipIf(!DATABASE_URL)('cobranca a distancia no banco', () => {
  let admin: Sql
  let application: ConexaoDeAplicacao
  let sql: Sql
  const companyId = randomUUID()
  const otherCompany = randomUUID()
  const customerId = randomUUID()
  const receivableId = randomUUID()

  beforeAll(async () => {
    await migrate(MIGRATION_URL!)
    admin = postgres(DATABASE_URL!, { max: 1 })
    application = await conectarComoAplicacao(admin, DATABASE_URL!)
    sql = application.sql

    for (const [id, prefix] of [
      [companyId, '3'],
      [otherCompany, '4'],
    ] as const) {
      const cnpj = cnpjDeTeste(prefix)
      await withTenant(
        sql,
        id,
        (tx) => tx`
          INSERT INTO companies (id, legal_name, cnpj, email, phone)
          VALUES (${id}, 'Loja da cobranca', ${cnpj}, ${`c@${cnpj}.local`}, '41999990000')
        `,
      )
    }
    await withTenant(sql, companyId, async (tx) => {
      await tx`
        INSERT INTO customers (id, company_id, name) VALUES (${customerId}, ${companyId}, 'Joana')
      `
      await tx`
        INSERT INTO receivables
          (id, company_id, customer_id, origin, description, amount_cents, net_amount_cents, due_date)
        VALUES (${receivableId}, ${companyId}, ${customerId}, 'manual', 'Fiado', 5000, 5000,
                '2026-12-23')
      `
    })
  }, 90_000)

  afterAll(async () => {
    await application?.encerrar()
    await admin?.end()
  })

  const newCharge = async () => {
    const externalReference = referenciaDaCobranca(companyId, randomUUID())
    const charge = {
      companyId,
      customerId,
      externalReference,
      amountCents: 5000,
      titulos: [{ receivableId, amountCents: 5000 }],
      createdAt: new Date('2026-12-23T13:00:00.000Z'),
    }
    await createCustomerChargeRepository(sql).registrar(charge)
    return { externalReference, charge }
  }

  const linkOf = (externalReference: string) =>
    withTenant(
      sql,
      companyId,
      (tx) => tx<{ provider_link_id: string | null; checkout_url: string | null }[]>`
        SELECT provider_link_id, checkout_url FROM customer_charges
         WHERE external_reference = ${externalReference}
      `,
    )

  it('sem o link, a referencia ja leva ao titulo', async () => {
    const { externalReference } = await newCharge()

    const found = await createCustomerChargeRepository(sql).porReferencia(
      companyId,
      externalReference,
    )

    expect(found).toMatchObject({
      status: 'pending',
      titulos: [{ receivableId, amountCents: 5000 }],
    })
    expect([...(await linkOf(externalReference))]).toEqual([
      { provider_link_id: null, checkout_url: null },
    ])
  })

  it('guarda o link depois, so naquela cobranca e so naquela loja', async () => {
    const [mine, another] = [await newCharge(), await newCharge()]
    const charges = createCustomerChargeRepository(sql)
    const link = {
      externalReference: mine.externalReference,
      providerLinkId: 'link_1',
      checkoutUrl: 'https://www.asaas.com/c/link_1',
      savedAt: new Date('2026-12-23T13:00:01.000Z'),
    }

    await charges.saveLink({ ...link, companyId: otherCompany })
    expect((await linkOf(mine.externalReference))[0]?.checkout_url).toBeNull()

    await charges.saveLink({ ...link, companyId })
    expect((await linkOf(mine.externalReference))[0]).toEqual({
      provider_link_id: 'link_1',
      checkout_url: 'https://www.asaas.com/c/link_1',
    })
    expect((await linkOf(another.externalReference))[0]?.checkout_url).toBeNull()
  })

  it('registrar de novo o mesmo pedido nao apaga o link nem duplica o titulo', async () => {
    const { externalReference, charge } = await newCharge()
    const charges = createCustomerChargeRepository(sql)
    const savedAt = new Date('2026-12-23T13:00:01.000Z')
    const checkoutUrl = 'https://www.asaas.com/c/link_2'
    await charges.saveLink({
      companyId,
      externalReference,
      providerLinkId: 'link_2',
      checkoutUrl,
      savedAt,
    })

    await charges.registrar(charge)

    const links = await linkOf(externalReference)
    expect(links).toHaveLength(1)
    expect(links[0]?.checkout_url).toBe(checkoutUrl)
    expect((await charges.porReferencia(companyId, externalReference))?.titulos).toHaveLength(1)
  })
})
