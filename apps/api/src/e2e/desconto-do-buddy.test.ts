import { randomInt, randomUUID } from 'node:crypto'
import { createAgentRuntime } from '@na-regua/agent'
import { modelThatAnswers } from '@na-regua/agent/test-support'
import { type IssueInvoiceRequest } from '@na-regua/contracts'
import { resumePendingInvoices } from '@na-regua/core'
import {
  createConfirmationStore,
  createInvoiceStore,
  createSaleFiscalReader,
  getClient,
  migrate,
  withTenant,
} from '@na-regua/db'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerErrorHandler } from '../plugins/error-handler.js'
import { registerSession } from '../plugins/session.js'
import { registerAgentRoutes } from '../routes/agent.js'
import { registerAuthRoutes } from '../routes/auth.js'
import { registerCadastroRoutes } from '../routes/cadastro.js'
import { registerEmissaoRoutes } from '../routes/fiscal.js'
import { registerSaleRoutes } from '../routes/sales.js'

/**
 * O valor que a proposta mostra e o valor gravado — TRI-097.
 *
 * O Buddy aceitava desconto por item, e a venda saia pelo preco cheio. Rotas, composicao e
 * Postgres de verdade; o modelo duble so escolhe a ferramenta e repete os fatos dela.
 */
const DATABASE_URL = process.env.DATABASE_URL
const MIGRATION_URL = process.env.DATABASE_MIGRATION_URL ?? DATABASE_URL

const PRICE_CENTS = 2_500
const PASSWORD = 'senha-de-teste'

type SaleArgs = {
  readonly items: readonly object[]
  readonly payments: readonly object[]
  readonly discountCents?: number
}
type Message = { readonly role: string; readonly content: unknown }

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

const cash = (amountCents?: number) => [
  { method: 'cash', ...(amountCents === undefined ? {} : { amountCents }) },
]
const coffees = (quantity: number, discountCents?: number) => ({
  productId: 'cafe torrado',
  quantity,
  ...(discountCents === undefined ? {} : { discountCents }),
})

describe.skipIf(!DATABASE_URL)('desconto por item no Buddy — TRI-097', () => {
  let composition: typeof import('../composition.js')
  let app: FastifyInstance
  let token = ''
  let companyId: string
  let productId: string
  let email: string
  let asked: SaleArgs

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

  const say = async (text: string): Promise<string> =>
    (await ok('POST', '/agent/messages', { text })).text.replace(/\s/g, ' ')

  /** O aceite vale so depois do segundo em que a proposta foi entregue. */
  async function accept(): Promise<string> {
    await new Promise((resolve) => setTimeout(resolve, 1_100))
    return say('pode')
  }

  async function propose(args: SaleArgs): Promise<string> {
    asked = args
    return say('vende cafe torrado com desconto')
  }

  const lastSale = async () => {
    const [sale] = await withTenant(
      sql(),
      companyId,
      (tx) => tx`
        SELECT s.id, (s.gross_amount_cents - s.discount_cents)::int AS charged,
               s.discount_cents::int AS discount, s.change_cents::int AS change,
               (SELECT sum(p.amount_cents)::int FROM payments p WHERE p.sale_id = s.id) AS paid,
               (SELECT sum(i.discount_cents)::int FROM sale_items i WHERE i.sale_id = s.id)
                 AS "itemDiscount"
        FROM sales s WHERE s.company_id = ${companyId}
        ORDER BY s.number DESC LIMIT 1
      `,
    )
    return sale
  }

  beforeAll(async () => {
    for (const [name, value] of Object.entries({
      NODE_ENV: 'test',
      API_URL: 'http://localhost:3333',
      JWT_SECRET: 'segredo-que-o-e2e-nao-usa',
      REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379',
      FISCAL_PROVIDER: 'fake',
      FISCAL_AMBIENTE: 'homologacao',
    })) {
      vi.stubEnv(name, value)
    }
    await migrate(MIGRATION_URL!)
    composition = await import('../composition.js')
  }, 90_000)

  /** Uma loja por caso: a conversa e o numero da venda comecam do zero. */
  beforeEach(async () => {
    const { modelo } = modelThatAnswers(({ prompt }) => {
      const last = (prompt as Message[]).at(-1)
      const content = JSON.stringify(last?.content)
      if (last?.role === 'tool') {
        const facts = /"fatos":(\[.*?\])/.exec(content)?.[1]
        if (facts === undefined) return { texto: /"mensagem":"(.*?)"/.exec(content)?.[1] ?? '' }
        return { texto: `${(JSON.parse(facts) as string[]).join('; ')}. Posso confirmar?` }
      }
      return content.includes('"pode"')
        ? { tool: 'accept_proposal', args: {} }
        : { tool: 'create_sale', args: asked }
    }, 'openai/modelo-de-teste')

    app = Fastify({ logger: false })
    registerErrorHandler(app)
    const authDeps = composition.buildAuthDeps()
    registerSession(app, authDeps.sessions)
    registerAuthRoutes(app, authDeps)
    registerCadastroRoutes(app, composition.buildCadastroDeps())
    registerSaleRoutes(app, composition.buildSaleDeps())
    registerEmissaoRoutes(app, composition.buildEmissaoDeps())
    registerAgentRoutes(app, {
      runtime: createAgentRuntime({
        model: modelo,
        useCases: composition.buildAgentUseCases(),
        confirmations: createConfirmationStore(sql()),
      }),
    })

    token = ''
    const cnpj = validCnpj()
    email = `dona-${cnpj}@loja.local`
    const account = await ok('POST', '/auth/signup', {
      name: 'Dona do Desconto',
      email,
      phone: `419${randomInt(10_000_000, 99_999_999)}`,
      secret: PASSWORD,
      legalName: 'Loja do Desconto LTDA',
      cnpj,
      acceptedLegalTerms: true,
    })
    token = account.token
    companyId = account.activeCompanyId
    productId = (
      await ok('POST', '/produtos', {
        description: 'Cafe torrado',
        unitOfMeasure: 'un',
        costPriceCents: 1_000,
        salePriceCents: PRICE_CENTS,
        stock: 50,
        ncm: '09011110',
        cfop: '5102',
        taxSituationCode: '102',
      })
    ).id
  }, 30_000)

  afterAll(async () => {
    await app?.close()
    await composition?.shutdown()
    vi.unstubAllEnvs()
  })

  it.each([
    {
      name: 'no item, cliente entrega R$ 50',
      args: { items: [coffees(2, 500)], payments: cash(5_000) },
      shown: 'desconto: R$ 5,00; total: R$ 45,00; troco: R$ 5,00',
      saved: { charged: 4_500, discount: 500, change: 500, paid: 4_500, itemDiscount: 0 },
    },
    {
      name: 'no item, cliente entrega R$ 60',
      args: { items: [coffees(2, 500)], payments: cash(6_000) },
      shown: 'desconto: R$ 5,00; total: R$ 45,00; troco: R$ 15,00',
      saved: { charged: 4_500, discount: 500, change: 1_500, paid: 4_500, itemDiscount: 0 },
    },
    {
      name: 'no item, sem dizer quanto o cliente entregou',
      args: { items: [coffees(2, 500)], payments: cash() },
      shown: 'desconto: R$ 5,00; total: R$ 45,00. Posso',
      saved: { charged: 4_500, discount: 500, change: 0, paid: 4_500, itemDiscount: 0 },
    },
    {
      name: 'no total, como sempre foi',
      args: { items: [coffees(2)], discountCents: 500, payments: cash(5_000) },
      shown: 'desconto: R$ 5,00; total: R$ 45,00; troco: R$ 5,00',
      saved: { charged: 4_500, discount: 500, change: 500, paid: 4_500, itemDiscount: 0 },
    },
    {
      name: 'em dois itens e no total, somados',
      args: { items: [coffees(2, 500), coffees(1, 200)], discountCents: 300, payments: cash() },
      shown: 'desconto: R$ 10,00; total: R$ 65,00. Posso',
      saved: { charged: 6_500, discount: 1_000, change: 0, paid: 6_500, itemDiscount: 0 },
    },
  ])('desconto $name: grava o que a proposta mostrou', async ({ args, shown, saved }) => {
    expect(await propose(args)).toContain(shown)
    await accept()
    expect(await lastSale()).toMatchObject(saved)
  })

  it('quem tem teto de 10% nao passa dele pelo desconto do item', async () => {
    await withTenant(
      sql(),
      companyId,
      (tx) => tx`UPDATE company_users SET role = 'staff' WHERE company_id = ${companyId}`,
    )
    /* O papel vai na sessao: vale a partir da proxima entrada. */
    token = (await ok('POST', '/auth/login', { identifier: email, secret: PASSWORD })).token
    await propose({ items: [coffees(2, 501)], payments: cash() })
    expect(await accept()).toMatch(/10%/)
    expect(await lastSale()).toBeUndefined()

    await propose({ items: [coffees(2, 500)], payments: cash() })
    await accept()
    expect(await lastSale()).toMatchObject({ charged: 4_500 })
  })

  it('devolvida em duas vezes, volta o que foi pago', async () => {
    await propose({ items: [coffees(2, 500)], payments: cash(5_000) })
    await accept()
    const { id, paid } = (await lastSale())!
    const giveBackOne = () =>
      ok('POST', `/sales/${id}/devolucao`, {
        reason: 'Defeito',
        items: [{ productId, quantity: 1 }],
      })

    const refunds = [await giveBackOne(), await giveBackOne()].map((r) => r.refundCents)
    expect(refunds).toEqual([2_250, 2_250])
    expect(paid).toBe(4_500)
  })

  it('a nota sai pelo valor cobrado', async () => {
    await propose({ items: [coffees(2, 500)], payments: cash(5_000) })
    await accept()
    const { id } = (await lastSale())!
    await ok('POST', `/vendas/${id}/nota`)
    await withTenant(
      sql(),
      companyId,
      (tx) => tx`
        UPDATE invoices SET updated_at = updated_at - interval '3 minutes' WHERE sale_id = ${id}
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
    expect(sent).toMatchObject([
      {
        items: [{ quantity: 2, unitPriceCents: PRICE_CENTS, discountCents: 500 }],
        payments: [{ method: 'cash', amountCents: 4_500 }],
      },
    ])
  })

  /* A proposta que ja estava na tela quando a versao nova entrou no ar. */
  it('proposta antiga, com o desconto no item, nao grava e diz o que fazer', async () => {
    await propose({ items: [coffees(2)], payments: cash(5_000) })
    const changed = await withTenant(
      sql(),
      companyId,
      (tx) => tx`
        UPDATE confirmations
        SET payload = jsonb_set(payload, '{args,entrada,items,0,discountCents}', '500')
        WHERE company_id = ${companyId} RETURNING id
      `,
    )
    expect(changed).toHaveLength(1)

    expect(await accept()).toMatch(/desconto.*total da venda/i)
    expect(await lastSale()).toBeUndefined()
  })
})
