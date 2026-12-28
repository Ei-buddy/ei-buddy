import { randomInt, randomUUID } from 'node:crypto'
import {
  createInvoiceStore,
  createServiceInvoiceRepository,
  getClient,
  migrate,
  withTenant,
} from '@na-regua/db'
import {
  connectProviderFaults,
  type ProviderFaultsControl,
} from '@na-regua/provider-faults/control'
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
 * Estornar a venda com a nota a caminho — TRI-038.
 *
 * Rotas, composicao, Postgres e Redis de verdade, com o provedor derrubado pelo
 * controle de falhas. A regra e as corridas tem suite em `core` e `db`; aqui se prova
 * a fiacao: quem estorna pergunta ao emissor certo, e a tela le o estado certo. O
 * envio, que e do worker, aparece como o carimbo que ele deixa no banco.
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

describe.skipIf(!DATABASE_URL || !REDIS_URL)('estorno com a nota a caminho — TRI-038', () => {
  let composition: typeof import('../composition.js')
  let app: FastifyInstance
  let providers: ProviderFaultsControl
  let token = ''
  let companyId: string
  let productId: string

  const sql = () => getClient(DATABASE_URL!)
  const nfce = () => createInvoiceStore(sql(), 'homologacao')
  const nfse = () => createServiceInvoiceRepository(sql(), 'homologacao')

  const send = (method: 'POST' | 'GET', url: string, payload?: object) =>
    app.inject({
      method,
      url,
      headers: {
        ...(token === '' ? {} : { authorization: `Bearer ${token}` }),
        'idempotency-key': randomUUID(),
      },
      ...(payload === undefined ? {} : { payload }),
    })

  async function ok(method: 'POST' | 'GET', url: string, payload?: object) {
    const response = await send(method, url, payload)
    expect(response.statusCode, `${method} ${url}: ${response.body}`).toBeLessThan(300)
    return response.body === '' ? undefined : response.json()
  }

  const newSale = async (): Promise<string> =>
    (
      await ok('POST', '/sales', {
        items: [{ productId, quantity: 1, unitPriceCents: 1_990 }],
        payments: [{ method: 'cash', amountCents: 1_990 }],
      })
    ).sale.id

  const reverse = (saleId: string) =>
    send('POST', `/sales/${saleId}/cancelar`, { reason: 'Cliente desistiu' })

  const saleStatusOf = (saleId: string) =>
    withTenant(
      sql(),
      companyId,
      (tx) => tx<{ status: string }[]>`SELECT status FROM sales WHERE id = ${saleId}`,
    ).then(([row]) => row!.status)

  /** O tempo em que um envio ainda poderia estar chegando passou. */
  const letSendingWindowPass = (table: 'invoices' | 'service_invoices', saleId: string) =>
    withTenant(
      sql(),
      companyId,
      (tx) => tx`
        UPDATE ${tx(table)} SET last_sent_at = last_sent_at - interval '3 minutes'
        WHERE sale_id = ${saleId}
      `,
    )

  beforeAll(async () => {
    for (const [name, value] of Object.entries({
      NODE_ENV: 'test',
      API_URL: 'http://localhost:3333',
      JWT_SECRET: 'segredo-que-o-e2e-nao-usa',
      FISCAL_PROVIDER: 'fake',
      FISCAL_AMBIENTE: 'homologacao',
      PROVIDER_FAULTS: '1',
    })) {
      vi.stubEnv(name, value)
    }
    await migrate(MIGRATION_URL!)
    composition = await import('../composition.js')
    providers = await connectProviderFaults(REDIS_URL)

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
      name: 'Dona do Estorno',
      email: `dona-${cnpj}@loja.local`,
      phone: `419${randomInt(10_000_000, 99_999_999)}`,
      secret: 'senha-de-teste',
      legalName: 'Loja do Estorno LTDA',
      cnpj,
      acceptedLegalTerms: true,
    })
    token = account.token
    const [company] = await sql()<{ id: string }[]>`SELECT id FROM companies WHERE cnpj = ${cnpj}`
    companyId = company!.id
    const product = await ok('POST', '/produtos', {
      description: 'Cafe torrado 500g',
      unitOfMeasure: 'un',
      salePriceCents: 1_990,
      costPriceCents: 1_200,
      stock: 10,
      ncm: '09011110',
      cfop: '5102',
      taxSituationCode: '102',
    })
    productId = product.id
  }, 90_000)

  afterAll(async () => {
    if (companyId !== undefined) await providers.comeBack('fiscal', companyId)
    await providers?.close()
    await app?.close()
    await composition?.shutdown()
    vi.unstubAllEnvs()
  })

  it('a nota que ainda nao foi enviada e retirada junto, e a venda nao emite mais', async () => {
    const saleId = await newSale()
    await ok('POST', `/vendas/${saleId}/nota`)
    const pending = await ok('GET', `/vendas/${saleId}/nota`)
    expect(pending).toMatchObject({ status: 'processing', isWithdrawn: false })

    expect((await reverse(saleId)).statusCode).toBe(204)

    /* O job que ja estava na fila chega agora ao worker, e nao ganha o carimbo. */
    const { requestedAt } = pending
    expect(await nfce().markSent({ companyId, saleId, requestedAt })).toBeUndefined()
    expect((await send('POST', `/vendas/${saleId}/nota`)).statusCode).toBe(404)
  })

  it('NFC-e enviada com o provedor fora: recusa dizendo o que fazer, e aceita quando ele volta', async () => {
    const saleId = await newSale()
    await ok('POST', `/vendas/${saleId}/nota`)
    const { requestedAt } = await ok('GET', `/vendas/${saleId}/nota`)
    expect(await nfce().markSent({ companyId, saleId, requestedAt })).toBeDefined()
    await providers.goDown('fiscal', companyId)

    const refused = await reverse(saleId)
    expect(refused.statusCode).toBe(409)
    expect(refused.json().error.message).toMatch(/não está respondendo.*Nada foi estornado/)
    expect(await saleStatusOf(saleId)).not.toBe('cancelled')
    expect(await ok('GET', `/vendas/${saleId}/nota`)).toMatchObject({
      status: 'processing',
      isWithdrawn: true,
    })

    await providers.comeBack('fiscal', companyId)
    const tooSoon = await reverse(saleId)
    expect(tooSoon.json().error.message).toMatch(/Espere 2 minutos/)

    await letSendingWindowPass('invoices', saleId)
    expect((await reverse(saleId)).statusCode).toBe(204)
    expect(await saleStatusOf(saleId)).toBe('cancelled')
    expect(await ok('GET', `/vendas/${saleId}/nota`)).toMatchObject({ status: 'rejected' })
  })

  it('NFS-e enviada com o provedor fora: a mesma regra', async () => {
    const saleId = await newSale()
    const requestedAt = new Date()
    const content = { amountCents: 1_990, discountCents: 0, description: 'Corte' }
    const opened = await nfse().open(companyId, saleId, { ...content, requestedAt })
    expect(opened).toBe('opened')
    expect(await nfse().markSent(companyId, saleId, requestedAt.toISOString(), content)).toBe(true)
    await providers.goDown('fiscal', companyId)

    const refused = await reverse(saleId)
    expect(refused.statusCode).toBe(409)
    expect(refused.json().error.message).toMatch(/NFS-e.*não está respondendo/)

    await providers.comeBack('fiscal', companyId)
    await letSendingWindowPass('service_invoices', saleId)
    expect((await reverse(saleId)).statusCode).toBe(204)
    expect((await nfse().find(companyId, saleId))?.status).toBe('rejected')
  })

  describe('cancelamento da NFC-e com a resposta perdida — NR-441, TRI-095', () => {
    const REASON = 'Cliente desistiu da compra no caixa'
    const cancel = (saleId: string) =>
      send('POST', `/vendas/${saleId}/nota/cancelamento`, { reason: REASON })

    async function authorizedSale(): Promise<string> {
      const saleId = await newSale()
      await nfce().save({
        companyId,
        saleId,
        resultado: {
          status: 'authorized',
          accessKey: Array.from({ length: 44 }, () => randomInt(10)).join(''),
          number: randomInt(1, 900_000_000),
          series: 1,
          danfeUrl: 'https://focus.invalid/danfe.html',
          xml: '<nfe/>',
          issuedAt: new Date().toISOString(),
        },
      })
      return saleId
    }

    /** A SEFAZ cancela, e nem a resposta nem a consulta chegam aqui. */
    async function cancelLosingTheAnswer(saleId: string) {
      await providers.goDown('fiscal', companyId, { afterProcessing: true })
      const lost = await cancel(saleId)
      await providers.comeBack('fiscal', companyId)
      expect(lost.statusCode).toBe(409)
      expect(lost.json().error.message).toMatch(/não respondeu agora/)
      expect(await ok('GET', `/vendas/${saleId}/nota`)).toMatchObject({ status: 'authorized' })
      expect((await reverse(saleId)).statusCode, 'a nota ainda trava o estorno').toBe(409)
    }

    const storedCancellation = (saleId: string) =>
      withTenant(
        sql(),
        companyId,
        (tx) => tx<{ status: string; protocol: string; xml: string; trail: number }[]>`
          SELECT status, cancellation_protocol AS protocol, cancellation_xml AS xml,
                 (SELECT count(*)::int FROM audit_logs
                   WHERE entity_id = ${saleId} AND after ->> 'invoice' = 'cancelled') AS trail
            FROM invoices WHERE sale_id = ${saleId}
        `,
      ).then(([row]) => row)

    it.each([
      ['dentro do prazo', false],
      ['com o prazo vencido no meio tempo', true],
    ])('%s: tentar de novo acha a nota cancelada e destrava o estorno', async (_case, isLate) => {
      const saleId = await authorizedSale()
      await cancelLosingTheAnswer(saleId)
      if (isLate) {
        await withTenant(
          sql(),
          companyId,
          (tx) => tx`
            UPDATE invoices SET issued_at = issued_at - interval '31 minutes'
            WHERE sale_id = ${saleId}
          `,
        )
      }

      const again = await cancel(saleId)
      expect(again.statusCode, again.body).toBe(200)

      expect(await storedCancellation(saleId)).toEqual({
        status: 'cancelled',
        protocol: again.json().protocol,
        xml: expect.stringContaining('110111'),
        trail: 1,
      })
      expect((await reverse(saleId)).statusCode).toBe(204)
    })

    it('fora do prazo e com a nota valendo la, continua recusada', async () => {
      const saleId = await authorizedSale()
      await withTenant(
        sql(),
        companyId,
        (tx) => tx`
          UPDATE invoices SET issued_at = issued_at - interval '31 minutes'
          WHERE sale_id = ${saleId}
        `,
      )
      const refused = await cancel(saleId)
      expect(refused.statusCode).toBe(409)
      expect(refused.json().error.message).toMatch(/Passou o prazo/)
      expect(await storedCancellation(saleId)).toMatchObject({ status: 'authorized', trail: 0 })
    })
  })
})
