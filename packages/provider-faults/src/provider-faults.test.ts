import { randomUUID } from 'node:crypto'
import { createServer, type AddressInfo } from 'node:net'
import { createFakeSubscriptionProvider } from '@na-regua/billing'
import {
  clienteDaLoja,
  pedidoDeAssinatura,
  verificarContratoDeAssinatura,
} from '@na-regua/billing/contract'
import { ErroDeIntegracao, type ServiceInvoiceRequest } from '@na-regua/contracts'
import { criarEmailEmLog, criarEmailSmtp } from '@na-regua/email'
import {
  criarEmissorFalsoComGuarda,
  criarEmissorNfsenFalso,
  InMemoryInvoiceStore,
} from '@na-regua/fiscal'
import { pedidoValido, verificarContratoDoEmissor } from '@na-regua/fiscal/contract'
import { createFakePaymentGateway, criarGatewayAsaas } from '@na-regua/payments'
import {
  pedidoDeBoleto,
  pedidoDeCartao,
  pedidoDeLink,
  pedidoDePix,
  pedidoDeToken,
  verificarContratoDoGateway,
} from '@na-regua/payments/contract'
import { Redis } from 'ioredis'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { connectProviderFaults, EVERYONE, type ProviderFaultsControl } from './control.js'
import { faultKey } from './fault-store.js'
import { createProviderFaults, type ProviderFaults } from './index.js'
import { SMTP_GREETING_TIMEOUT_MS } from './real-failures.js'

/**
 * Dois processos no papel de um: `control` e o teste do navegador, `faults` e a
 * api ou o worker, cada um com a sua conexao. Entre eles so ha o Redis.
 *
 * Sem `REDIS_URL` a suite e pulada.
 */
const REDIS_URL = process.env.REDIS_URL

/** Longe do prazo de qualquer adapter: quem desiste primeiro e ele. */
const FOREVER_MS = 60_000

const serviceInvoice = (companyId: string): ServiceInvoiceRequest => ({
  companyId,
  saleId: randomUUID(),
  provider: { cnpj: '12345678000195', cityIbgeCode: '4106902', simplesNacional: 'me_epp' },
  service: { nationalServiceCode: '01.07.01', description: 'Corte de cabelo', amountCents: 8_000 },
  competenceDate: '2026-11-20',
  requestedAt: '2026-11-20T18:30:00.000Z',
})

describe.skipIf(!REDIS_URL)('falha simulada nos provedores falsos — NR-422', () => {
  let control: ProviderFaultsControl
  let faults: ProviderFaults
  let redis: Redis

  beforeAll(async () => {
    redis = new Redis(REDIS_URL!)
    faults = createProviderFaults({ redisUrl: REDIS_URL! })
  })
  /* Um controle por teste: `close` desliga o que ele ligou, falhe ou nao. */
  const freshControl = async () => (control = await connectProviderFaults(REDIS_URL))
  beforeAll(freshControl)
  afterEach(async () => {
    vi.restoreAllMocks()
    await control.close()
    await freshControl()
  })
  afterAll(async () => {
    await control.close()
    faults.close()
    await redis.quit()
  })

  const invoicesWith = (store = new InMemoryInvoiceStore()) =>
    criarEmissorFalsoComGuarda(store, faults.invoices)

  describe('sem nada ligado, o falso continua no contrato da porta', () => {
    verificarContratoDoGateway('gateway com o controle', () =>
      faults.payments(createFakePaymentGateway()),
    )
    verificarContratoDeAssinatura('mensalidade com o controle', () =>
      faults.billing(createFakeSubscriptionProvider()),
    )
    verificarContratoDoEmissor('emissor com o controle', () => invoicesWith())
  })

  describe('fora do ar', () => {
    it('todo metodo de pagamento que vai a rede falha, e volta com comeBack', async () => {
      const companyId = randomUUID()
      const gateway = faults.payments(createFakePaymentGateway())
      const calls = [
        () => gateway.createPixCharge(pedidoDePix({ companyId, externalReference: 'pix' })),
        () => gateway.getPixCharge({ companyId, chargeId: 'pay_000001' }),
        () =>
          gateway.createBoletoCharge(pedidoDeBoleto({ companyId, externalReference: 'boleto' })),
        () => gateway.tokenizeCard(pedidoDeToken({ companyId })),
        () => gateway.createCardCharge(pedidoDeCartao({ companyId, externalReference: 'cartao' })),
        () => gateway.createPaymentLink(pedidoDeLink({ companyId, externalReference: 'link' })),
      ]

      await control.goDown('payments', companyId)
      for (const call of calls) await expect(call()).rejects.toThrow('fetch failed')
      expect(await control.hits('payments', companyId)).toBe(calls.length)

      await control.comeBack('payments', companyId)
      for (const call of calls) await expect(call()).resolves.toBeDefined()
    })

    it('todo metodo da mensalidade que vai a rede falha como o adapter do Asaas', async () => {
      const companyId = randomUUID()
      const provider = faults.billing(createFakeSubscriptionProvider())
      await provider.ensureCustomer(clienteDaLoja({ companyId }))
      const { providerSubscriptionId: id } = await provider.createSubscription(
        pedidoDeAssinatura({ companyId, externalReference: companyId }),
      )

      await control.goDown('billing', companyId)
      const calls = [
        provider.ensureCustomer(clienteDaLoja({ companyId })),
        provider.createSubscription(
          pedidoDeAssinatura({ companyId, externalReference: companyId }),
        ),
        provider.openInvoice(id),
        provider.invoiceStatus(id, 'fatura'),
        provider.settledInvoices(id),
        provider.referenceOf(id),
        provider.discountFirstInvoice(id, 100),
        provider.changePlan(id, { planCode: 'completo', amountCents: 100 }),
        provider.cancelSubscription({
          companyId,
          providerSubscriptionId: id,
          reason: 'fechou a loja',
          requestedAt: '2026-09-02T13:00:00.000Z',
        }),
      ]
      for (const outcome of await Promise.allSettled(calls)) {
        expect(outcome).toMatchObject({
          status: 'rejected',
          reason: { name: 'ErroDeIntegracao', message: 'O Asaas não respondeu.' },
        })
      }

      await control.comeBack('billing', companyId)
      expect((await provider.openInvoice(id))?.status).toBe('pending')
    })

    it('a nota nao sai nem fica guardada, e a mesma venda sai quando volta', async () => {
      const companyId = randomUUID()
      const store = new InMemoryInvoiceStore()
      const issuer = invoicesWith(store)
      const request = pedidoValido({ companyId })

      await control.goDown('fiscal', companyId)
      await expect(issuer.issue(request)).rejects.toThrow('fetch failed')
      expect(await store.findBySale(companyId, request.saleId)).toBeUndefined()

      await control.comeBack('fiscal', companyId)
      const issued = await issuer.issue(request)
      if (issued.status !== 'authorized') throw new Error('era para autorizar')

      await control.goDown('fiscal', companyId)
      const cancel = () =>
        issuer.cancel({
          companyId,
          accessKey: issued.accessKey,
          reason: 'Venda registrada com o valor errado',
          requestedAt: '2026-09-02T13:10:00.000Z',
        })
      await expect(cancel()).rejects.toThrow('fetch failed')
      await expect(issuer.consult(request)).rejects.toThrow('fetch failed')
      await control.comeBack('fiscal', companyId)
      expect((await issuer.consult(request))?.status).toBe('authorized')
      expect((await cancel()).status).toBe('cancelled')
    })

    it('e-mail: `send` engole a queda, e `enviarOuFalhar` a conta', async () => {
      const to = `${randomUUID()}@loja.invalid`
      const message = { to, subject: 'Assunto', text: 'corpo' }
      const delivered = vi.spyOn(console, 'info').mockReturnValue()
      const warned = vi.spyOn(console, 'warn').mockReturnValue()
      const email = faults.email(criarEmailEmLog(false))

      /* O alvo digitado com outra caixa e o mesmo endereco. */
      await control.goDown('email', to.toUpperCase())
      await expect(email.send(message)).resolves.toBeUndefined()
      await expect(email.enviarOuFalhar(message)).rejects.toMatchObject({ code: 'ESOCKET' })
      expect(await email.test(to)).toMatchObject({
        ok: false,
        reason: expect.stringContaining('ECONNREFUSED'),
      })
      expect(delivered).not.toHaveBeenCalled()
      expect(warned.mock.calls.join()).not.toContain(to)

      await control.comeBack('email', to)
      await email.enviarOuFalhar(message)
      expect(delivered.mock.calls.join()).toContain(to)
    })

    it('o e-mail por SMTP de verdade nunca e trocado', () => {
      const smtp = criarEmailSmtp({ host: '127.0.0.1', port: 1, secure: false, from: 'a@b.c' })
      expect(faults.email(smtp)).toBe(smtp)
    })

    it('extrato: nada entra, e o erro e o comum das integracoes', async () => {
      const companyId = randomUUID()
      const saved: unknown[] = []
      const writer = faults.bankStatements<{ companyId: string }>({
        insertIgnoringDuplicates: async (rows) => saved.push(...rows),
      })
      await control.goDown('banking', companyId)
      await expect(writer.insertIgnoringDuplicates([{ companyId }])).rejects.toBeInstanceOf(
        ErroDeIntegracao,
      )
      expect(saved).toEqual([])
    })

    it('o erro e o que o adapter verdadeiro daria com a porta fechada', async () => {
      const server = createServer().listen(0, '127.0.0.1')
      await new Promise((resolve) => server.once('listening', resolve))
      const { port } = server.address() as AddressInfo
      await new Promise((resolve) => server.close(resolve))
      const real = criarGatewayAsaas({
        ambiente: 'sandbox',
        credenciais: { apiKeyDaEmpresa: async () => 'chave' },
        fetch: (_url, init) => fetch(`http://127.0.0.1:${port}`, init),
      })
      const companyId = randomUUID()
      await control.goDown('payments', companyId)

      const failureOf = (call: Promise<unknown>) =>
        call.then(
          () => undefined,
          (error: Error) => ({
            type: error.constructor.name,
            message: error.message,
            code: (error.cause as { code?: string } | undefined)?.code,
          }),
        )
      const expected = await failureOf(real.createPixCharge(pedidoDePix({ companyId })))
      expect(expected).toBeDefined()
      expect(
        await failureOf(
          faults.payments(createFakePaymentGateway()).createPixCharge(pedidoDePix({ companyId })),
        ),
      ).toEqual(expected)
    })
  })

  describe('caiu depois de processar', () => {
    it('a cobranca existe no provedor, e tentar de novo devolve a mesma', async () => {
      const companyId = randomUUID()
      const fake = createFakePaymentGateway()
      const gateway = faults.payments(fake)
      const request = pedidoDePix({ companyId })

      await control.goDown('payments', companyId, { afterProcessing: true })
      await expect(gateway.createPixCharge(request)).rejects.toMatchObject({
        cause: { code: 'ECONNRESET' },
      })
      const charged = await fake.getPixCharge({ companyId, chargeId: 'pay_000001' })
      expect(charged?.externalReference).toBe(request.externalReference)

      await control.comeBack('payments', companyId)
      expect((await gateway.createPixCharge(request)).chargeId).toBe('pay_000001')
    })

    it('NFC-e: a nossa guarda nao sabe da nota, e a nova tentativa traz a mesma', async () => {
      const companyId = randomUUID()
      const store = new InMemoryInvoiceStore()
      const issuer = invoicesWith(store)
      const request = pedidoValido({ companyId })

      await control.goDown('fiscal', companyId, { afterProcessing: true })
      await expect(issuer.issue(request)).rejects.toThrow('fetch failed')
      expect(await store.findBySale(companyId, request.saleId)).toBeUndefined()

      await control.comeBack('fiscal', companyId)
      expect(await issuer.issue(request)).toMatchObject({ status: 'authorized', number: 1 })
      /* A venda seguinte e a 2: a perdida nao gastou um segundo numero. */
      const next = await issuer.issue(pedidoValido({ companyId, saleId: randomUUID() }))
      expect(next).toMatchObject({ number: 2 })
    })

    it('NFS-e: o envio perdido nao vira uma segunda nota', async () => {
      const companyId = randomUUID()
      const fake = criarEmissorNfsenFalso()
      const issuer = faults.serviceInvoices(fake)
      const request = serviceInvoice(companyId)

      await control.goDown('fiscal', companyId, { afterProcessing: true })
      await expect(issuer.issue(request)).rejects.toThrow('fetch failed')
      expect(fake.enviadas()).toBe(1)

      await control.comeBack('fiscal', companyId)
      expect(await issuer.issue(request)).toEqual({ status: 'processing' })
      expect(fake.enviadas()).toBe(1)
      expect((await issuer.consult(request))?.status).toBe('authorized')
    })

    it('mensalidade: a recorrencia e uma so', async () => {
      const companyId = randomUUID()
      const fake = createFakeSubscriptionProvider()
      const provider = faults.billing(fake)
      const request = pedidoDeAssinatura({ companyId, externalReference: companyId })

      await control.goDown('billing', companyId, { afterProcessing: true })
      await expect(provider.createSubscription(request)).rejects.toThrow('O Asaas não respondeu.')
      const { providerSubscriptionId } = await fake.createSubscription(request)

      await control.comeBack('billing', companyId)
      const again = await provider.createSubscription(request)
      expect(again.providerSubscriptionId).toBe(providerSubscriptionId)
    })

    it('e-mail: saiu, e quem mandou recebe erro', async () => {
      const to = `${randomUUID()}@loja.invalid`
      const delivered = vi.spyOn(console, 'info').mockReturnValue()
      vi.spyOn(console, 'warn').mockReturnValue()
      await control.goDown('email', to, { afterProcessing: true })
      const email = faults.email(criarEmailEmLog(false))
      await expect(
        email.enviarOuFalhar({ to, subject: 'Assunto', text: 'corpo' }),
      ).rejects.toThrow()
      expect(delivered.mock.calls.join()).toContain(to)
    })
  })

  describe('lento', () => {
    it('dentro do prazo do adapter, responde certo e atrasado', async () => {
      const companyId = randomUUID()
      const to = `${companyId}@loja.invalid`
      vi.spyOn(console, 'info').mockReturnValue()
      const failed = vi.spyOn(console, 'warn').mockReturnValue()
      const DELAY_MS = 300
      for (const provider of ['payments', 'fiscal', 'billing'] as const) {
        await control.slowDown(provider, companyId, DELAY_MS)
      }
      await control.slowDown('email', to, DELAY_MS)

      const startedAt = performance.now()
      const [pix, invoice, customer] = await Promise.all([
        faults.payments(createFakePaymentGateway()).createPixCharge(pedidoDePix({ companyId })),
        invoicesWith().issue(pedidoValido({ companyId })),
        faults
          .billing(createFakeSubscriptionProvider())
          .ensureCustomer(clienteDaLoja({ companyId })),
        faults.email(criarEmailEmLog(false)).enviarOuFalhar({ to, subject: 'a', text: 'b' }),
      ])
      /* O relogio do `setTimeout` pode adiantar uma fracao de milissegundo. */
      expect(performance.now() - startedAt).toBeGreaterThanOrEqual(DELAY_MS - 5)
      expect(pix.status).toBe('pending')
      expect(invoice.status).toBe('authorized')
      expect(customer).toMatch(/^cus_/)
      expect(failed).not.toHaveBeenCalled()
    })

    it('acima do prazo, cada um desiste no prazo e com o erro do adapter', async () => {
      const companyId = randomUUID()
      const to = `${companyId}@loja.invalid`
      vi.spyOn(console, 'info').mockReturnValue()
      vi.spyOn(console, 'warn').mockReturnValue()
      for (const provider of ['payments', 'fiscal', 'billing', 'banking'] as const) {
        await control.slowDown(provider, companyId, FOREVER_MS)
      }
      await control.slowDown('email', to, FOREVER_MS)

      const failureOf = async (call: Promise<unknown>) => {
        const startedAt = performance.now()
        const error = await call.then(
          () => undefined,
          (reason: Error) => reason,
        )
        return { name: error?.name, seconds: Math.round((performance.now() - startedAt) / 1_000) }
      }
      const fakeGateway = createFakePaymentGateway()
      const [payment, invoice, service, billing, bank, email] = await Promise.all([
        failureOf(faults.payments(fakeGateway).createPixCharge(pedidoDePix({ companyId }))),
        failureOf(invoicesWith().issue(pedidoValido({ companyId }))),
        failureOf(
          faults
            .serviceInvoices(criarEmissorNfsenFalso())
            .consult({ companyId, saleId: randomUUID() }),
        ),
        failureOf(
          faults
            .billing(createFakeSubscriptionProvider())
            .ensureCustomer(clienteDaLoja({ companyId })),
        ),
        failureOf(
          faults
            .bankStatements<{ companyId: string }>({ insertIgnoringDuplicates: async () => 1 })
            .insertIgnoringDuplicates([{ companyId }]),
        ),
        failureOf(
          faults.email(criarEmailEmLog(false)).enviarOuFalhar({ to, subject: 'a', text: 'b' }),
        ),
      ])
      expect(payment).toEqual({ name: 'TimeoutError', seconds: 15 })
      expect(invoice).toEqual({ name: 'ErroDeIntegracao', seconds: 20 })
      expect(service).toEqual({ name: 'ErroDeIntegracao', seconds: 20 })
      expect(billing).toEqual({ name: 'ErroDeIntegracao', seconds: 15 })
      expect(bank).toEqual({ name: 'ErroDeIntegracao', seconds: 15 })
      expect(email).toEqual({ name: 'Error', seconds: SMTP_GREETING_TIMEOUT_MS / 1_000 })
      /* Quem desistiu fomos nos: o provedor processou. */
      expect(await fakeGateway.getPixCharge({ companyId, chargeId: 'pay_000001' })).toBeDefined()
    }, 40_000)
  })

  describe('isolamento e valor invalido', () => {
    const pay = (companyId: string) =>
      faults
        .payments(createFakePaymentGateway())
        .createPixCharge(pedidoDePix({ companyId }))
        .then(
          () => 'ok',
          () => 'caiu',
        )

    it('a queda de uma loja nao alcanca a outra, nem outro provedor da mesma', async () => {
      const [a, b] = [randomUUID(), randomUUID()]
      await control.goDown('payments', a)
      expect([await pay(a), await pay(b)]).toEqual(['caiu', 'ok'])
      expect((await invoicesWith().issue(pedidoValido({ companyId: a }))).status).toBe('authorized')
    })

    it('fechar um controle nao desliga o que o outro ligou', async () => {
      const [mine, theirs] = [randomUUID(), randomUUID()]
      const other = await connectProviderFaults(REDIS_URL)
      await other.goDown('payments', theirs)
      await control.goDown('payments', mine)
      await other.close()
      expect([await pay(mine), await pay(theirs)]).toEqual(['caiu', 'ok'])
    })

    it('a falha vence sozinha', async () => {
      const companyId = randomUUID()
      await control.goDown('payments', companyId, { ttlMs: 50 })
      await expect.poll(() => pay(companyId)).toBe('ok')
    })

    it.each([
      'lixo',
      'null',
      '{}',
      '{"kind":"down"}',
      '{"kind":"explodir","afterProcessing":true}',
      '{"kind":"slow","delayMs":-1}',
      '{"kind":"slow","delayMs":"5000"}',
      '{"kind":"slow","delayMs":999999999}',
    ])('valor invalido no Redis (%s) nao liga nada', async (value) => {
      const companyId = randomUUID()
      await redis.set(faultKey('payments', companyId), value, 'PX', 5_000)
      expect(await pay(companyId)).toBe('ok')
    })

    it('o controle recusa alvo vazio, provedor desconhecido e demora sem sentido', async () => {
      await expect(control.goDown('payments', ' ')).rejects.toThrow(/qual loja/)
      await expect(control.goDown('payments', undefined as never)).rejects.toThrow(/qual loja/)
      await expect(control.goDown('correios' as never, EVERYONE)).rejects.toThrow(/desconhecido/)
      await expect(control.slowDown('payments', randomUUID(), Number.NaN)).rejects.toThrow()
      await expect(control.slowDown('payments', randomUUID(), 0)).rejects.toThrow()
    })

    it('com o Redis fora, o provedor falso segue de pe', async () => {
      const alone = createProviderFaults({ redisUrl: 'redis://127.0.0.1:1' })
      const gateway = alone.payments(createFakePaymentGateway())
      expect((await gateway.createPixCharge(pedidoDePix())).status).toBe('pending')
      alone.close()
    })
  })
})

describe('producao', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('o pacote recusa montar, mesmo se alguem o carregar', () => {
    vi.stubEnv('NODE_ENV', 'production')
    expect(() => createProviderFaults({ redisUrl: 'redis://127.0.0.1:1' })).toThrow(/producao/)
  })
})
