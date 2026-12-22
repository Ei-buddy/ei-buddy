import { randomUUID } from 'node:crypto'
import postgres, { type Sql } from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createChartOfAccountsRepository } from './chart-of-accounts-repository.js'
import { CONFIGURACAO_DA_CONEXAO } from './connection.js'
import { migrate } from './migrate.js'
import { createReportRepository } from './report-repository.js'
import { createSaleHistoryRepository } from './sale-history-repository.js'
import { cnpjDeTeste, conectarComoAplicacao, type ConexaoDeAplicacao } from './test-support.js'
import { withTenant } from './tenant.js'

/**
 * Loja pequena e loja grande dividindo a mesma conexao — NR-314.
 *
 * O Postgres guarda o plano da consulta preparada por conexao. Com RLS o texto e
 * igual para todas as lojas, e o plano feito para uma de poucas vendas atendia a
 * grande: o historico foi de 0,35 s para mais de seis minutos, e dez pedidos
 * assim paravam a api. Medir uma loja so nao mostrava nada.
 *
 * Os dois consertos sao provados em separado: o plano por loja, e o formato da
 * consulta, que tem de ser rapido MESMO com o plano errado.
 */
const DATABASE_URL = process.env.DATABASE_URL
const MIGRATION_URL = process.env.DATABASE_MIGRATION_URL ?? DATABASE_URL

const SP = 'America/Sao_Paulo'
const ANO = ['2026-01-01', '2026-12-31'] as const
const PAGINA = { offset: 0, limite: 20 }
/* Com o formato antigo eram 400 milhoes de comparacoes por consulta. */
const VENDAS_DA_GRANDE = 20_000

describe.skipIf(!DATABASE_URL)('plano por loja — NR-314', () => {
  let admin: Sql
  let grande: string
  let pequena: string
  const abertas: ConexaoDeAplicacao[] = []

  async function conectar(connection: Record<string, string | number> = {}): Promise<Sql> {
    /* Uma conexao so: e nela que o plano da pequena ficaria guardado. */
    const c = await conectarComoAplicacao(admin, DATABASE_URL!, { max: 1, connection })
    abertas.push(c)
    return c.sql
  }

  /** Metade das vendas com nota; uma em cem, com um item devolvido. */
  async function criarLoja(sql: Sql, prefixo: string, vendas: number): Promise<string> {
    const id = randomUUID()
    const cnpj = cnpjDeTeste(prefixo)
    await withTenant(sql, id, async (tx) => {
      await tx`
        INSERT INTO companies (id, legal_name, cnpj, email, phone)
        VALUES (${id}, 'Loja do plano', ${cnpj}, ${`p@${cnpj}.local`}, '41999990000')
      `
      await tx`
        INSERT INTO sales (company_id, number, gross_amount_cents, discount_cents,
                           net_amount_cents, tax_amount_cents, cost_amount_cents, created_at)
        SELECT ${id}, n, 1000, 0, 900, 100, 400, '2026-06-10T12:00:00Z'
        FROM generate_series(1, ${vendas}::int) n
      `
      await tx`
        INSERT INTO sale_items (company_id, sale_id, description, unit_of_measure, quantity,
                                returned_quantity, unit_price_cents, total_cents, cost_price_cents)
        SELECT ${id}, s.id, 'Cafe', 'un', 2, CASE WHEN s.number % 100 = 1 THEN 1 ELSE 0 END,
               500, 1000, 200
        FROM sales s
      `
      await tx`
        INSERT INTO invoices (company_id, sale_id, environment, access_key, number, series, status)
        SELECT ${id}, s.id, 'homologacao', ${prefixo} || lpad(s.number::text, 43, '0'), s.number, 1,
               'authorized'
        FROM sales s WHERE s.number % 2 = 1
      `
    })
    return id
  }

  const consultas = (sql: Sql) => {
    const historico = createSaleHistoryRepository(sql, SP, 'homologacao')
    const relatorio = createReportRepository(sql, SP, 'homologacao')
    const contas = createChartOfAccountsRepository(sql, SP, 'homologacao')
    return {
      historico: (loja: string) => historico.list(loja, PAGINA),
      faturamento: (loja: string) => relatorio.revenueByMonth(loja, ...ANO),
      clientes: (loja: string) => relatorio.topCustomers(loja, ...ANO, 10),
      dre: (loja: string) => contas.totalsBetween(loja, ...ANO),
    }
  }

  beforeAll(async () => {
    await migrate(MIGRATION_URL!)
    admin = postgres(DATABASE_URL!, { max: 2, onnotice: () => {} })
    const sql = await conectar()
    pequena = await criarLoja(sql, '6', 1)
    grande = await criarLoja(sql, '7', VENDAS_DA_GRANDE)
    await admin`ANALYZE sales`
    await admin`ANALYZE sale_items`
    await admin`ANALYZE invoices`
  }, 120_000)

  afterAll(async () => {
    /* Sem conferir as referencias linha a linha: apagar 20 mil vendas levava mais
       que o teste. As tabelas saem juntas, entao nada fica apontando para nada. */
    const lojas = [pequena, grande].filter(Boolean)
    await admin?.begin(async (tx) => {
      await tx`SET LOCAL session_replication_role = replica`
      await tx`DELETE FROM invoices WHERE company_id = ANY(${lojas}::uuid[])`
      await tx`DELETE FROM sale_items WHERE company_id = ANY(${lojas}::uuid[])`
      await tx`DELETE FROM sales WHERE company_id = ANY(${lojas}::uuid[])`
      await tx`DELETE FROM companies WHERE id = ANY(${lojas}::uuid[])`
    })
    for (const c of abertas) await c.encerrar()
    await admin?.end({ timeout: 5 })
  }, 60_000)

  it('a conexao da aplicacao planeja a cada consulta e tem prazo', async () => {
    const sql = await conectar()
    const [ajuste] = await sql<{ plano: string; prazo: string; jit: string }[]>`
      SELECT current_setting('plan_cache_mode') AS plano,
             current_setting('statement_timeout') AS prazo,
             current_setting('jit') AS jit
    `
    expect(ajuste).toEqual({ plano: 'force_custom_plan', prazo: '30s', jit: 'off' })
    expect(CONFIGURACAO_DA_CONEXAO.plan_cache_mode).toBe('force_custom_plan')
  })

  it('nenhuma consulta de venda guarda o plano de uma loja para a outra', async () => {
    const sql = await conectar()
    /* O Postgres so cogita guardar o plano depois da quinta vez. */
    for (const consulta of Object.values(consultas(sql))) {
      for (let i = 0; i < 8; i++) await consulta(pequena)
    }
    const [planos] = await sql<{ guardados: number; na_hora: number }[]>`
      SELECT sum(generic_plans)::int AS guardados, sum(custom_plans)::int AS na_hora
      FROM pg_prepared_statements WHERE statement LIKE ${'%recorte AS%'}
    `
    expect(planos?.guardados).toBe(0)
    expect(planos?.na_hora).toBeGreaterThanOrEqual(32)
  })

  it.each(['historico', 'faturamento', 'clientes', 'dre'] as const)(
    '%s: mesmo com o plano da loja pequena, a grande responde a tempo',
    async (nome) => {
      /* O pior caso, de proposito: o plano guardado, e um prazo curto. */
      const sql = await conectar({ plan_cache_mode: 'auto', statement_timeout: 5_000 })
      const consulta = consultas(sql)[nome]
      for (let i = 0; i < 8; i++) await consulta(pequena)
      await expect(consulta(grande)).resolves.toBeTruthy()
    },
    30_000,
  )

  it('e os numeros da grande estao certos', async () => {
    const { historico, dre } = consultas(await conectar())
    const { resumo, total } = await historico(grande)
    /* Imposto so na metade com nota: 10 mil x R$ 1,00. */
    expect({ total, imposto: resumo.taxCents, liquido: resumo.netCents }).toEqual({
      total: VENDAS_DA_GRANDE,
      imposto: 1_000_000,
      liquido: 19_000_000,
    })
    /* Custo de 20 mil vendas a R$ 4,00, menos 200 itens devolvidos a R$ 2,00. */
    const cmv = (await dre(grande)).find((l) => l.accountName === 'cmv')
    expect(cmv?.amountCents).toBe(8_000_000 - 40_000)
  })
})
