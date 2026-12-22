import { randomUUID } from 'node:crypto'
import postgres, { type Sql } from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createLowStockNotices } from './low-stock-repository.js'
import { migrate } from './migrate.js'
import { withTenant } from './tenant.js'
import { cnpjDeTeste, conectarComoAplicacao, type ConexaoDeAplicacao } from './test-support.js'

/** O que o resumo de estoque baixo le e lembra — RF-026, NR-272. Com RLS valendo. */
const DATABASE_URL = process.env.DATABASE_URL
const MIGRATION_URL = process.env.DATABASE_MIGRATION_URL ?? DATABASE_URL
const AGORA = new Date('2026-12-22T10:29:00.000Z')

describe.skipIf(!DATABASE_URL)('estoque baixo — NR-272', () => {
  let admin: Sql
  let aplicacao: ConexaoDeAplicacao
  let sql: Sql
  let empresaA: string
  let empresaB: string
  let avisos: ReturnType<typeof createLowStockNotices>

  async function criarEmpresa(prefixo: string): Promise<string> {
    const id = randomUUID()
    const cnpj = cnpjDeTeste(prefixo)
    await withTenant(
      sql,
      id,
      (tx) => tx`
        INSERT INTO companies (id, legal_name, cnpj, email, phone)
        VALUES (${id}, 'Loja Estoque', ${cnpj}, ${`c@${cnpj}.local`}, '41999990000')
      `,
    )
    return id
  }

  async function criarProduto(
    empresa: string,
    nome: string,
    stock: number,
    minStock: number,
    ativo = true,
  ): Promise<string> {
    const id = randomUUID()
    await withTenant(
      sql,
      empresa,
      (tx) => tx`
        INSERT INTO products (id, company_id, description, internal_code, unit_of_measure,
                              sale_price_cents, cost_price_cents, stock, min_stock, is_active)
        VALUES (${id}, ${empresa}, ${nome}, ${id.slice(0, 8)}, 'un', 1000, 500, ${stock},
                ${minStock}, ${ativo})
      `,
    )
    return id
  }

  const mudarEstoque = (empresa: string, id: string, stock: number) =>
    withTenant(sql, empresa, (tx) => tx`UPDATE products SET stock = ${stock} WHERE id = ${id}`)

  const nomes = async (empresa: string) =>
    (await avisos.newlyBelowMinimum(empresa)).map((p) => p.description)

  beforeAll(async () => {
    const r = await migrate(MIGRATION_URL!)
    expect([...r.aplicadas, ...r.jaEstavam]).toContain('0061_aviso_de_estoque_baixo')
    admin = postgres(DATABASE_URL!, { max: 3, onnotice: () => {} })
    aplicacao = await conectarComoAplicacao(admin, DATABASE_URL!)
    sql = aplicacao.sql
    empresaA = await criarEmpresa('5')
    empresaB = await criarEmpresa('6')
    avisos = createLowStockNotices(sql)
  }, 60_000)

  afterAll(async () => {
    for (const empresa of [empresaA, empresaB].filter(Boolean)) {
      await withTenant(sql, empresa, async (tx) => {
        await tx`DELETE FROM products`
        await tx`DELETE FROM companies`
      })
    }
    await aplicacao?.encerrar()
    await admin?.end()
  })

  it('so o que esta abaixo do minimo, com o que mais falta primeiro', async () => {
    await criarProduto(empresaA, 'Quase la', 4, 5)
    await criarProduto(empresaA, 'Negativo', -2, 5)
    await criarProduto(empresaA, 'No minimo', 5, 5)
    await criarProduto(empresaA, 'Sem minimo', 0, 0)
    await criarProduto(empresaA, 'Fora de linha', 0, 5, false)
    await criarProduto(empresaB, 'De outra loja', 0, 5)

    expect(await nomes(empresaA)).toEqual(['Negativo', 'Quase la'])
    expect(await nomes(empresaB)).toEqual(['De outra loja'])
  })

  it('cada queda avisa uma vez; reposto e caido de novo, avisa de novo', async () => {
    const id = await criarProduto(empresaA, 'Sobe e desce', 1, 5)
    const pendentes = await avisos.newlyBelowMinimum(empresaA)
    await avisos.markNotified(
      empresaA,
      pendentes.map((p) => p.id),
      AGORA,
    )
    expect(await nomes(empresaA)).toEqual([])

    /* Caiu mais, mas e a mesma queda. */
    await mudarEstoque(empresaA, id, 0)
    expect(await nomes(empresaA)).toEqual([])

    await mudarEstoque(empresaA, id, 20)
    expect(await nomes(empresaA)).toEqual([])
    await mudarEstoque(empresaA, id, 3)
    expect(await nomes(empresaA)).toEqual(['Sobe e desce'])
  })

  it('marcar de uma loja nao cala a outra', async () => {
    const [daB] = await avisos.newlyBelowMinimum(empresaB)
    await avisos.markNotified(empresaA, [daB!.id], AGORA)
    expect(await nomes(empresaB)).toEqual(['De outra loja'])
  })
})
