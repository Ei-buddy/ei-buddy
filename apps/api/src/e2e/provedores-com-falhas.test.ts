import { randomInt, randomUUID } from 'node:crypto'
import { getClient, migrate } from '@na-regua/db'
import {
  connectProviderFaults,
  type ProviderFaultsControl,
} from '@na-regua/provider-faults/control'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { registerErrorHandler } from '../plugins/error-handler.js'
import { registerSession } from '../plugins/session.js'
import { registerAssinaturaRoutes } from '../routes/assinatura.js'
import { registerAuthRoutes } from '../routes/auth.js'
import { registerConciliacaoRoutes } from '../routes/conciliacao.js'

/**
 * A api montada como em desenvolvimento, com `PROVIDER_FAULTS=1`, e a falha ligada
 * por fora, pelo Redis — NR-422.
 *
 * Nenhum adapter e trocado aqui: o que se prova e que a composicao obedece ao
 * controle, com o servidor no ar. O que cada adapter faz ao falhar esta em
 * `packages/provider-faults`.
 *
 * Sem `DATABASE_URL` ou `REDIS_URL` a suite e pulada.
 */
const DATABASE_URL = process.env.DATABASE_URL
const MIGRATION_URL = process.env.DATABASE_MIGRATION_URL ?? DATABASE_URL
const REDIS_URL = process.env.REDIS_URL

function validCnpj(base12: string): string {
  const digit = (numbers: number[], weights: number[]): number => {
    const rest = numbers.reduce((sum, n, i) => sum + n * weights[i]!, 0) % 11
    return rest < 2 ? 0 : 11 - rest
  }
  const base = base12.split('').map(Number)
  const first = digit(base, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2])
  const second = digit([...base, first], [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2])
  return `${base12}${first}${second}`
}

const STATEMENT = ['Data;Historico;Valor', '05/11/2026;PAG ALUGUEL;-1500,00'].join('\n')

describe.skipIf(!DATABASE_URL || !REDIS_URL)('provedores falsos com falha — NR-422', () => {
  let composition: typeof import('../composition.js')
  let app: FastifyInstance
  let control: ProviderFaultsControl

  type Shop = { readonly companyId: string; readonly token: string }

  async function newShop(): Promise<Shop> {
    const cnpj = validCnpj(`${String(Date.now()).slice(-8)}${randomInt(1_000, 9_999)}`)
    const signup = await app.inject({
      method: 'POST',
      url: '/auth/signup',
      payload: {
        name: 'Dona da Loja',
        email: `dona-nr422@${cnpj}.local`,
        phone: `419${randomInt(10_000_000, 99_999_999)}`,
        secret: 'senha-de-teste',
        legalName: 'Loja das Falhas LTDA',
        cnpj,
        acceptedLegalTerms: true,
      },
    })
    expect(signup.statusCode).toBe(201)
    const [company] = await getClient(DATABASE_URL!)<{ id: string }[]>`
      SELECT id FROM companies WHERE cnpj = ${cnpj}
    `
    return { companyId: company!.id, token: signup.json().token }
  }

  const post = (shop: Shop, url: string, payload: object) =>
    app.inject({
      method: 'POST',
      url,
      headers: { authorization: `Bearer ${shop.token}` },
      payload,
    })
  const importStatement = (shop: Shop) =>
    post(shop, '/extratos', {
      filename: 'extrato.csv',
      contentBase64: Buffer.from(STATEMENT, 'utf8').toString('base64'),
    })
  const subscribe = (shop: Shop) => post(shop, '/assinatura', { planCode: 'completo' })

  beforeAll(async () => {
    const environment = {
      API_URL: 'http://localhost:3333',
      JWT_SECRET: 'segredo-que-o-e2e-nao-usa',
      PROVIDER_FAULTS: '1',
      /* Sem a chave a mensalidade e a falsa. */
      ASAAS_API_KEY: '',
      BILLING_TRIAL_DAYS: '16',
      BILLING_TRIAL_WARNING_DAYS: '6',
      BILLING_GRACE_DAYS: '8',
      BILLING_TRIAL_PLAN: 'completo',
    }
    for (const [name, value] of Object.entries(environment)) vi.stubEnv(name, value)
    composition = await import('../composition.js')
    await migrate(MIGRATION_URL!)

    app = Fastify({ logger: false })
    registerErrorHandler(app)
    const auth = composition.buildAuthDeps()
    registerSession(app, auth.sessions)
    registerAuthRoutes(app, auth)
    registerConciliacaoRoutes(app, composition.buildConciliacaoDeps())
    registerAssinaturaRoutes(app, composition.buildAssinaturaDeps())
    await app.ready()
    control = await connectProviderFaults(REDIS_URL)
  }, 120_000)

  afterEach(async () => {
    await control.close()
    control = await connectProviderFaults(REDIS_URL)
  })
  afterAll(async () => {
    await control?.close()
    await app?.close()
  })

  it('extrato: a loja com o banco fora nao importa, a outra importa, e depois volta', async () => {
    const [down, healthy] = [await newShop(), await newShop()]
    await control.goDown('banking', down.companyId)

    expect((await importStatement(down)).statusCode).toBe(500)
    expect((await importStatement(healthy)).json()).toMatchObject({ imported: 1 })

    await control.comeBack('banking', down.companyId)
    /* `ignored: 0`: a tentativa que falhou nao deixou nada gravado. */
    expect((await importStatement(down)).json()).toMatchObject({ imported: 1, ignored: 0 })
  })

  it('mensalidade: assinar responde 502, e a segunda tentativa assina', async () => {
    const shop = await newShop()
    await control.goDown('billing', shop.companyId, { afterProcessing: true })
    const failed = await subscribe(shop)
    expect(failed.statusCode).toBe(502)
    expect(failed.json().error.code).toBe('PROVIDER_UNAVAILABLE')

    await control.comeBack('billing', shop.companyId)
    expect((await subscribe(shop)).statusCode).toBe(200)

    /* A fatura traz so o id da recorrencia, e o alvo continua sendo a loja. */
    await control.goDown('billing', shop.companyId)
    const invoice = await app.inject({
      method: 'GET',
      url: '/assinatura/fatura',
      headers: { authorization: `Bearer ${shop.token}` },
    })
    expect(invoice.statusCode).toBe(502)
  })

  it('pagamento: o link da cobranca sai do gateway falso, que cai e volta', async () => {
    const companyId = randomUUID()
    const createLink = () =>
      composition.montarGatewayDePagamento()!.createPaymentLink({
        companyId,
        externalReference: 'cobranca-1',
        amountCents: 4_990,
        description: 'Pagamento de valores em aberto',
        requestedAt: '2026-11-20T18:30:00.000Z',
      })
    await control.goDown('payments', companyId, { afterProcessing: true })
    await expect(createLink()).rejects.toThrow('fetch failed')
    await control.comeBack('payments', companyId)
    const link = await createLink()
    expect((await createLink()).linkId).toBe(link.linkId)
  })
})
