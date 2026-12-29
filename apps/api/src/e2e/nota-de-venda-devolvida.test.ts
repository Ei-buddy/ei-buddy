import { randomInt, randomUUID } from 'node:crypto'
import { type IssueInvoiceRequest, type ServiceInvoiceRequest } from '@na-regua/contracts'
import { issueServiceInvoiceJob, resumePendingInvoices } from '@na-regua/core'
import {
  createInvoiceStore,
  createSaleFiscalReader,
  createServiceInvoiceRepository,
  getClient,
  migrate,
  withTenant,
} from '@na-regua/db'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { registerErrorHandler } from '../plugins/error-handler.js'
import { registerRateLimit } from '../plugins/rate-limit.js'
import { registerSession } from '../plugins/session.js'
import { registerAuthRoutes } from '../routes/auth.js'
import { registerCadastroRoutes } from '../routes/cadastro.js'
import { registerEmissaoRoutes } from '../routes/fiscal.js'
import { registerSaleRoutes } from '../routes/sales.js'

/**
 * Vender com desconto, devolver parte e pedir a nota — TRI-094, TRI-096.
 *
 * Rotas, composicao, Postgres e Redis de verdade. A conta tem suite em `core` e `db`; aqui
 * se prova que o valor que a rota diz ter devolvido, o que a tela mostra e o que vai para o
 * emissor sao o mesmo dinheiro. O envio e o caso de uso do worker, com um emissor que so
 * guarda o que recebeu.
 */
const DATABASE_URL = process.env.DATABASE_URL
const MIGRATION_URL = process.env.DATABASE_MIGRATION_URL ?? DATABASE_URL
const REDIS_URL = process.env.REDIS_URL

const checkDigit = (numbers: number[], weights: number[]): number => {
  const rest = numbers.reduce((sum, n, i) => sum + n * weights[i]!, 0) % 11
  return rest < 2 ? 0 : 11 - rest
}

function validCnpj(): string {
  const base = [...`${randomInt(10_000_000, 99_999_999)}0001`].map(Number)
  base.push(checkDigit(base, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]))
  base.push(checkDigit(base, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]))
  return base.join('')
}

describe.skipIf(!DATABASE_URL || !REDIS_URL)('nota de venda devolvida em parte — TRI-094', () => {
  let composition: typeof import('../composition.js')
  let app: FastifyInstance
  let token = ''
  let companyId: string
  let productId: string
  let serviceId: string

  const sql = () => getClient(DATABASE_URL!)

  async function ok(method: 'POST' | 'GET', url: string, payload?: object) {
    const response = await app.inject({
      method,
      url,
      headers: {
        ...(token === '' ? {} : { authorization: `Bearer ${token}` }),
        'idempotency-key': randomUUID(),
      },
      ...(payload === undefined ? {} : { payload }),
    })
    expect(response.statusCode, `${method} ${url}: ${response.body}`).toBeLessThan(300)
    return response.body === '' ? undefined : response.json()
  }

  /** A retomada do worker sobre o pedido gravado. */
  async function sendPending(saleId: string): Promise<IssueInvoiceRequest | undefined> {
    await withTenant(
      sql(),
      companyId,
      (tx) => tx`
        UPDATE invoices SET updated_at = updated_at - interval '3 minutes'
        WHERE sale_id = ${saleId}
      `,
    )
    const sent: IssueInvoiceRequest[] = []
    await resumePendingInvoices(
      {
        requests: createInvoiceStore(sql(), 'homologacao'),
        sales: createSaleFiscalReader(sql()),
        invoices: {
          issue: async (request) => {
            sent.push(request)
            return { status: 'rejected', rejection: { code: '1', message: 'teste' } }
          },
          consult: async () => undefined,
        },
        now: () => new Date(),
      },
      companyId,
    )
    return sent.find((r) => r.saleId === saleId)
  }

  beforeAll(async () => {
    for (const [name, value] of Object.entries({
      NODE_ENV: 'test',
      API_URL: 'http://localhost:3333',
      JWT_SECRET: 'segredo-que-o-e2e-nao-usa',
      FISCAL_PROVIDER: 'fake',
      FISCAL_AMBIENTE: 'homologacao',
    })) {
      vi.stubEnv(name, value)
    }
    await migrate(MIGRATION_URL!)
    composition = await import('../composition.js')

    app = Fastify({ logger: false })
    registerErrorHandler(app)
    await registerRateLimit(app)
    const authDeps = composition.buildAuthDeps()
    registerSession(app, authDeps.sessions)
    registerAuthRoutes(app, authDeps)
    registerCadastroRoutes(app, composition.buildCadastroDeps())
    registerSaleRoutes(app, composition.buildSaleDeps())
    registerEmissaoRoutes(app, composition.buildEmissaoDeps())

    const cnpj = validCnpj()
    const account = await ok('POST', '/auth/signup', {
      name: 'Dona da Devolucao',
      email: `dona-${cnpj}@loja.local`,
      phone: `419${randomInt(10_000_000, 99_999_999)}`,
      secret: 'senha-de-teste',
      legalName: 'Loja da Devolucao LTDA',
      cnpj,
      acceptedLegalTerms: true,
    })
    token = account.token
    const [company] = await sql()<{ id: string }[]>`SELECT id FROM companies WHERE cnpj = ${cnpj}`
    companyId = company!.id
    const product = { unitOfMeasure: 'un', costPriceCents: 1_200, stock: 10 }
    productId = (
      await ok('POST', '/produtos', {
        ...product,
        description: 'Cafe torrado 500g',
        salePriceCents: 5_000,
        ncm: '09011110',
        cfop: '5102',
        taxSituationCode: '102',
      })
    ).id
    serviceId = (
      await ok('POST', '/produtos', {
        ...product,
        description: 'Corte',
        salePriceCents: 6_000,
        nbsCode: '101011000',
      })
    ).id
  }, 90_000)

  afterAll(async () => {
    await app?.close()
    await composition?.shutdown()
    vi.unstubAllEnvs()
  })

  it('o devolvido, o que a tela mostra e a nota somam o que foi pago', async () => {
    const { sale } = await ok('POST', '/sales', {
      items: [{ productId, quantity: 2, unitPriceCents: 5_000 }],
      discountCents: 1_000,
      payments: [{ method: 'cash', amountCents: 9_000 }],
    })
    await ok('POST', `/vendas/${sale.id}/nota`)
    const returned = await ok('POST', `/sales/${sale.id}/devolucao`, {
      reason: 'Defeito',
      items: [{ productId, quantity: 1 }],
    })
    expect(returned).toMatchObject({ refundCents: 4_500, paidBackCents: 4_500 })
    expect(await ok('GET', `/sales/${sale.id}`)).toMatchObject({
      returnedAmountCents: 5_000,
      refundedAmountCents: 4_500,
    })

    /* A devolucao retirou o pedido: pedir de novo e o caminho comum. */
    await ok('POST', `/vendas/${sale.id}/nota`)
    expect(await sendPending(sale.id)).toMatchObject({
      items: [{ quantity: 1, unitPriceCents: 5_000, discountCents: 500 }],
      payments: [{ method: 'cash', amountCents: 4_500 }],
    })
  })

  it('NFS-e na fila com o conteudo antigo sai pelo que ficou', async () => {
    const { sale } = await ok('POST', '/sales', {
      items: [
        { productId: serviceId, quantity: 2, unitPriceCents: 6_000 },
        { productId, quantity: 1, unitPriceCents: 5_000 },
      ],
      discountCents: 1_700,
      payments: [{ method: 'cash', amountCents: 15_300 }],
    })
    await ok('POST', `/sales/${sale.id}/devolucao`, {
      reason: 'Defeito',
      items: [{ productId: serviceId, quantity: 1 }],
    })
    const nfse = createServiceInvoiceRepository(sql(), 'homologacao')
    const requestedAt = new Date()
    const old = { amountCents: 12_000, discountCents: 1_200, description: '2x Corte' }
    await nfse.open(companyId, sale.id, { ...old, requestedAt })

    const sent: ServiceInvoiceRequest[] = []
    await issueServiceInvoiceJob(
      {
        nfse,
        issuer: {
          issue: async (r) => (sent.push(r), { status: 'processing' }),
          consult: async () => undefined,
        },
        queue: { enqueueCheck: async () => undefined },
        now: () => new Date(),
      },
      {
        companyId,
        saleId: sale.id,
        provider: { cnpj: validCnpj(), cityIbgeCode: '4106902', simplesNacional: 'me_epp' },
        service: { nationalServiceCode: '060101', ...old },
        competenceDate: '2026-12-22',
        requestedAt: requestedAt.toISOString(),
      },
    )
    const kept = { amountCents: 6_000, discountCents: 600, description: '1x Corte' }
    expect(sent[0]?.service).toMatchObject(kept)
    expect(await nfse.find(companyId, sale.id)).toMatchObject(kept)
  })
})
