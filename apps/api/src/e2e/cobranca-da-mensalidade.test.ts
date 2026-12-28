import { randomInt, randomUUID } from 'node:crypto'
import { createFakeSubscriptionProvider } from '@na-regua/billing'
import { ErroDeIntegracao, signupInputSchema } from '@na-regua/contracts'
import {
  createCompanyRepository,
  createCouponRepository,
  createSubscriptionRepository,
  getClient,
  migrate,
  withPlatformScope,
} from '@na-regua/db'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { registerErrorHandler } from '../plugins/error-handler.js'
import { registerErrorReporting } from '../plugins/error-reporting.js'
import { registerRateLimit } from '../plugins/rate-limit.js'
import { registerSession } from '../plugins/session.js'
import { registerAssinaturaRoutes } from '../routes/assinatura.js'
import { registerAuthRoutes } from '../routes/auth.js'

/**
 * Escolher o plano e pagar a mensalidade, ponta a ponta — NR-063, NR-075.
 *
 * Rotas reais, repositorios reais, Postgres real, cadastro pela rota de
 * verdade (que ja abre o periodo de teste). So o PROVEDOR e o falso, guardado
 * pelo teste para fazer o papel de quem paga o Pix.
 *
 * O que so aparece na costura: a assinatura nasce em teste no cadastro,
 * assinar grava o plano sem ativar, a fatura sai com o Pix, e o Pix pago ativa
 * a loja na consulta seguinte — tudo atravessando a RLS por empresa.
 */

const DATABASE_URL = process.env.DATABASE_URL
const MIGRATION_URL = process.env.DATABASE_MIGRATION_URL ?? DATABASE_URL

type Composicao = typeof import('../composition.js')

function celularDeTeste(): string {
  return `41${randomInt(900_000_000, 999_999_999)}`
}

function cnpjValido(base12: string): string {
  const digito = (nums: number[], pesos: number[]): number => {
    const resto = nums.reduce((acc, n, i) => acc + n * pesos[i]!, 0) % 11
    return resto < 2 ? 0 : 11 - resto
  }
  const base = base12.split('').map(Number)
  const d1 = digito(base, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2])
  const d2 = digito([...base, d1], [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2])
  return `${base12}${d1}${d2}`
}

describe.skipIf(!DATABASE_URL)('mensalidade, do plano ao Pix pago — NR-063', () => {
  let app: FastifyInstance
  const reported: (string | undefined)[] = []
  let semCobranca: FastifyInstance
  let token: string
  const provedor = createFakeSubscriptionProvider()
  const como = () => ({ authorization: `Bearer ${token}` })

  beforeAll(async () => {
    vi.stubEnv('API_URL', process.env.API_URL ?? 'http://localhost:3333')
    vi.stubEnv('JWT_SECRET', process.env.JWT_SECRET ?? 'segredo-que-o-e2e-nao-usa')
    vi.stubEnv('REDIS_URL', process.env.REDIS_URL ?? 'redis://localhost:6379')
    /* Os prazos da QST-002: com eles o cadastro ja abre o teste. */
    vi.stubEnv('BILLING_TRIAL_DAYS', '16')
    vi.stubEnv('BILLING_TRIAL_WARNING_DAYS', '6')
    vi.stubEnv('BILLING_GRACE_DAYS', '8')
    vi.stubEnv('BILLING_TRIAL_PLAN', 'completo')
    const composicao: Composicao = await import('../composition.js')
    await migrate(MIGRATION_URL!)

    const sql = getClient(DATABASE_URL!)
    const subscriptions = createSubscriptionRepository(sql)
    const politica = { diasDeTeste: 16, diasDeAvisoDoFimDoTeste: 6, diasDeTolerancia: 8 }

    app = Fastify({ logger: false })
    registerErrorReporting(app, {
      report: (_error, context) => void reported.push(context?.route),
      flush: async () => undefined,
    })
    registerErrorHandler(app)
    await registerRateLimit(app)
    const authDeps = composicao.buildAuthDeps()
    registerSession(app, authDeps.sessions)
    registerAuthRoutes(app, authDeps)
    registerAssinaturaRoutes(app, {
      subscriptions,
      cobranca: {
        subscriptions,
        provider: provedor,
        companies: createCompanyRepository(sql),
        coupons: createCouponRepository(sql),
        politica,
      },
    })
    await app.ready()

    /* O mesmo servidor sem cobranca ligada: os planos aparecem, assinar nao. */
    semCobranca = Fastify({ logger: false })
    registerErrorHandler(semCobranca)
    await registerRateLimit(semCobranca)
    registerSession(semCobranca, authDeps.sessions)
    registerAssinaturaRoutes(semCobranca, { subscriptions })
    await semCobranca.ready()

    const cadastro = signupInputSchema.parse({
      name: 'Dona da Loja que Assina',
      email: `assina-${randomUUID()}@loja.local`,
      phone: celularDeTeste(),
      secret: 'senha-de-teste',
      legalName: 'Loja que Assina LTDA',
      cnpj: cnpjValido(`${randomInt(1_000_000, 9_999_999)}${String(Date.now()).slice(-5)}`),
      acceptedLegalTerms: true,
    })
    const r = await app.inject({ method: 'POST', url: '/auth/signup', payload: cadastro })
    expect(r.statusCode).toBe(201)
    token = r.json().token
  }, 90_000)

  afterAll(async () => {
    await app?.close()
    await semCobranca?.close()
  })

  it('os tres planos da QST-002, e a loja em teste desde o cadastro', async () => {
    const r = await app.inject({ method: 'GET', url: '/assinatura/planos', headers: como() })
    expect(r.statusCode).toBe(200)
    const corpo = r.json()
    expect(corpo.available).toBe(true)
    expect(
      corpo.plans.map((p: { code: string; monthlyPriceCents: number }) => [
        p.code,
        p.monthlyPriceCents,
      ]),
    ).toEqual([
      ['completo', 8900],
      ['uma-nota', 7900],
      ['sem-nota', 6900],
    ])
    expect(corpo.subscription.status).toBe('trial')
  })

  it('sem cobranca ligada, os planos aparecem mas assinar responde 503 com o motivo', async () => {
    const planos = await semCobranca.inject({
      method: 'GET',
      url: '/assinatura/planos',
      headers: como(),
    })
    expect(planos.json().available).toBe(false)

    const r = await semCobranca.inject({
      method: 'POST',
      url: '/assinatura',
      headers: como(),
      payload: { planCode: 'completo' },
    })
    expect(r.statusCode).toBe(503)
    expect(r.json().error.message).toMatch(/ainda não está ligada/)
  })

  it('plano que nao existe e 400', async () => {
    const r = await app.inject({
      method: 'POST',
      url: '/assinatura',
      headers: como(),
      payload: { planCode: 'gratis' },
    })
    expect(r.statusCode).toBe(400)
  })

  /* RF-113. Vem ANTES de assinar: a recusa nao pode deixar nada pela metade, e
     o teste seguinte, que assina a mesma loja, e a prova. */
  it('o provedor recusou: a tela le o motivo; fora do ar, pede para esperar', async () => {
    const assinar = () =>
      app.inject({
        method: 'POST',
        url: '/assinatura',
        headers: como(),
        payload: { planCode: 'completo' },
      })
    const falha = vi.spyOn(provedor, 'ensureCustomer')

    falha.mockRejectedValueOnce(
      new ErroDeIntegracao('O Asaas recusou o cadastro do cliente (HTTP 400).', {
        provedor: 'asaas',
        operacao: 'cadastrar cliente',
        status: 400,
        motivo: 'O CPF/CNPJ informado é inválido',
      }),
    )
    const recusou = await assinar()
    expect(recusou.statusCode).toBe(422)
    expect(reported).toEqual([])
    expect(recusou.json().error).toEqual({
      code: 'PROVIDER_REFUSED',
      message:
        'O sistema de cobrança recusou: O CPF/CNPJ informado é inválido. Nada foi cobrado. Confira os dados da loja em Empresa e tente de novo.',
    })

    falha.mockRejectedValueOnce(
      new ErroDeIntegracao('O Asaas não respondeu.', { provedor: 'asaas', operacao: 'POST' }),
    )
    const caiu = await assinar()
    expect(caiu.statusCode).toBe(502)
    /* Recusa e resposta; fora do ar e falha nossa de cobrar, e o time sabe — NR-405. */
    expect(reported).toEqual(['/assinatura'])
    expect(caiu.json().error.message).toMatch(/em alguns minutos/)
    falha.mockRestore()
  })

  it('assina, paga o Pix e a loja fica ativa', async () => {
    const assinou = await app.inject({
      method: 'POST',
      url: '/assinatura',
      headers: como(),
      payload: { planCode: 'uma-nota' },
    })
    expect(assinou.statusCode).toBe(200)
    /* Assinar nao e pagar: continua em teste, com a fatura vencendo no fim dele. */
    expect(assinou.json().subscription).toMatchObject({ status: 'trial', planCode: 'uma-nota' })

    const aberta = await app.inject({ method: 'GET', url: '/assinatura/fatura', headers: como() })
    expect(aberta.statusCode).toBe(200)
    const fatura = aberta.json().invoice
    expect(fatura).toMatchObject({ amountCents: 7900, status: 'pending' })
    expect(fatura.pix.payload.length).toBeGreaterThan(0)

    const pendente = await app.inject({
      method: 'GET',
      url: `/assinatura/fatura/${fatura.invoiceId}`,
      headers: como(),
    })
    expect(pendente.json()).toEqual({ status: 'pending' })

    provedor.pagarFatura(fatura.invoiceId)

    const paga = await app.inject({
      method: 'GET',
      url: `/assinatura/fatura/${fatura.invoiceId}`,
      headers: como(),
    })
    expect(paga.json()).toEqual({ status: 'paid' })

    const situacao = await app.inject({ method: 'GET', url: '/assinatura', headers: como() })
    expect(situacao.json()).toMatchObject({ status: 'active', canWrite: true })
  })

  it('o cupom mostra o valor final do plano antes de assinar, e a recusa vem com o motivo', async () => {
    const r = await app.inject({
      method: 'GET',
      url: '/assinatura/cupom/NAO-EXISTE?plano=completo',
      headers: como(),
    })
    expect(r.statusCode).toBe(200)
    expect(r.json()).toMatchObject({ status: 'rejected', rejection: { code: 'not_found' } })

    const semPlano = await app.inject({
      method: 'GET',
      url: '/assinatura/cupom/QUALQUER',
      headers: como(),
    })
    expect(semPlano.statusCode).toBe(400)
  })

  /*
   * NR-278: o cadastro diz "30% na primeira mensalidade" e grava o resgate.
   * Antes, a fatura saia cheia, e digitar o cupom de novo dava erro interno com
   * a mensalidade ja criada no provedor.
   */
  describe('loja que se cadastrou com cupom', () => {
    async function lojaIndicada(): Promise<{ headers: { authorization: string }; cupom: string }> {
      const cupom = `IND${randomInt(100_000_000, 999_999_999)}`
      const eu = await app.inject({ method: 'GET', url: '/auth/me', headers: como() })
      await withPlatformScope(
        getClient(DATABASE_URL!),
        (tx) => tx`SELECT * FROM coupon_create_for_company(${eu.json().activeCompanyId}, ${cupom})`,
      )
      const r = await app.inject({
        method: 'POST',
        url: '/auth/signup',
        payload: signupInputSchema.parse({
          name: 'Dona Indicada',
          email: `indicada-${randomUUID()}@loja.local`,
          phone: celularDeTeste(),
          secret: 'senha-de-teste',
          legalName: 'Loja Indicada LTDA',
          cnpj: cnpjValido(`${randomInt(1_000_000, 9_999_999)}${String(Date.now()).slice(-5)}`),
          acceptedLegalTerms: true,
          referralCode: cupom,
        }),
      })
      expect(r.statusCode).toBe(201)
      return { headers: { authorization: `Bearer ${r.json().token}` }, cupom }
    }

    const assina = (headers: { authorization: string }, payload: Record<string, string>) =>
      app.inject({ method: 'POST', url: '/assinatura', headers, payload })

    it('a tela mostra o cupom, e a primeira fatura sai com o desconto sem digitar nada', async () => {
      const { headers, cupom } = await lojaIndicada()

      const planos = await app.inject({ method: 'GET', url: '/assinatura/planos', headers })
      expect(planos.json().signupCoupon).toEqual({ code: cupom, discountPercent: 30 })
      const previa = await app.inject({
        method: 'GET',
        url: `/assinatura/cupom/${cupom}?plano=completo`,
        headers,
      })
      expect(previa.json()).toMatchObject({ status: 'applied', finalCents: 6230 })

      expect((await assina(headers, { planCode: 'completo' })).statusCode).toBe(200)
      const fatura = await app.inject({ method: 'GET', url: '/assinatura/fatura', headers })
      expect(fatura.json().invoice.amountCents).toBe(6230)

      /* Plano escolhido: o cupom ja foi usado, e a tela para de anunciar. */
      const depois = await app.inject({ method: 'GET', url: '/assinatura/planos', headers })
      expect(depois.json().signupCoupon).toBeNull()
    })

    it('digitar o mesmo cupom assina; outro cupom e recusado sem criar mensalidade', async () => {
      const { headers, cupom } = await lojaIndicada()
      const outra = await lojaIndicada()

      const recusada = await assina(headers, { planCode: 'completo', couponCode: outra.cupom })
      expect(recusada.statusCode).toBe(400)
      expect(recusada.json().error.message).toContain(`já usou o cupom ${cupom}`)
      const nenhuma = await app.inject({ method: 'GET', url: '/assinatura/fatura', headers })
      expect(nenhuma.json()).toEqual({ invoice: null })

      const r = await assina(headers, { planCode: 'completo', couponCode: cupom.toLowerCase() })
      expect(r.statusCode).toBe(200)
      const fatura = await app.inject({ method: 'GET', url: '/assinatura/fatura', headers })
      expect(fatura.json().invoice.amountCents).toBe(6230)
    })
  })

  it('cancela, usa ate o fim do que pagou, e volta sem ganhar o desconto de novo — NR-305', async () => {
    const r = await app.inject({
      method: 'POST',
      url: '/auth/signup',
      payload: signupInputSchema.parse({
        name: 'Dona que Cancela',
        email: `cancela-${randomUUID()}@loja.local`,
        phone: celularDeTeste(),
        secret: 'senha-de-teste',
        legalName: 'Loja que Cancela LTDA',
        cnpj: cnpjValido(`${randomInt(1_000_000, 9_999_999)}${String(Date.now()).slice(-5)}`),
        acceptedLegalTerms: true,
      }),
    })
    const headers = { authorization: `Bearer ${r.json().token}` }
    const chamar = (method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) =>
      app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload }) })

    /* Sem plano nao ha o que cancelar, e a tela le o motivo. */
    const cedo = await chamar('DELETE', '/assinatura')
    expect(cedo.statusCode).toBe(409)
    expect(cedo.json().error.message).toContain('ainda não escolheu um plano')

    await chamar('POST', '/assinatura', { planCode: 'completo' })
    const fatura = (await chamar('GET', '/assinatura/fatura')).json().invoice
    provedor.pagarFatura(fatura.invoiceId)
    await chamar('GET', `/assinatura/fatura/${fatura.invoiceId}`)
    const vencimento = (await chamar('GET', '/assinatura')).json().subscription.nextDueDate
    expect(vencimento > fatura.dueDate).toBe(true)

    const cancelou = await chamar('DELETE', '/assinatura')
    expect(cancelou.statusCode).toBe(200)
    expect(cancelou.json().subscription).toMatchObject({
      status: 'active',
      nextDueDate: null,
      cancelledAt: expect.any(String),
      currentPeriodEndsAt: `${vencimento}T23:59:59.999Z`,
    })
    expect((await chamar('GET', '/assinatura')).json()).toMatchObject({
      canWrite: true,
      notice: null,
    })
    expect((await chamar('GET', '/assinatura/fatura')).json()).toEqual({ invoice: null })

    /* Mudou de ideia: a nova cobranca so vem quando o periodo pago acaba. */
    const voltou = await chamar('POST', '/assinatura', { planCode: 'uma-nota' })
    expect(voltou.json().subscription).toMatchObject({
      status: 'active',
      planCode: 'uma-nota',
      nextDueDate: vencimento,
      cancelledAt: null,
      currentPeriodEndsAt: null,
    })
  })

  it('sem sessao, 401', async () => {
    const r = await app.inject({ method: 'GET', url: '/assinatura/fatura' })
    expect(r.statusCode).toBe(401)
  })
})
