import type { Role, SendMediaRequest, SendResult, SendTextRequest } from '@na-regua/contracts'
import { describe, expect, it } from 'vitest'
import { isAppError } from '../app-error.js'
import type { ExecutionContext } from '../context.js'
import type { CustomerChargeRepository } from '../ports/customer-charge-repository.js'
import type { MessageSender } from '../ports/message-sender.js'
import { InMemoryCustomerRepository } from '../registration/fakes.js'
import { PREFIXO_RECEBIVEL_DE_CARTAO } from '@na-regua/contracts'
import { InMemoryUsage } from '../usage/fakes.js'
import { InMemoryReceivables } from './fakes.js'
import {
  textoDaCobrancaAoCliente,
  type WhatsappConsent,
  type WhatsappConsentReader,
} from './cobranca-do-cliente.js'
import { sendCustomerCharge, type SendCustomerChargeDeps } from './send-customer-charge.js'

const AGORA = new Date('2026-09-09T12:00:00.000Z')
const ACEITE = new Date('2026-01-15T10:00:00.000Z')

function contexto(sobrescreve: Partial<ExecutionContext> = {}): ExecutionContext {
  return {
    companyId: 'emp-1',
    userId: 'usr-1',
    role: 'owner' as Role,
    channel: 'app',
    requestId: 'req-cobranca-1',
    now: AGORA,
    ...sobrescreve,
  }
}

class FakeMessageSender implements MessageSender {
  readonly enviadas: SendTextRequest[] = []
  recusa: Extract<SendResult, { status: 'rejected' }> | undefined

  async sendText(request: SendTextRequest): Promise<SendResult> {
    this.enviadas.push(request)
    if (this.recusa !== undefined) return this.recusa
    return {
      status: 'sent',
      messageId: `msg-${this.enviadas.length}`,
      to: request.to,
      sentAt: request.requestedAt,
    }
  }

  async sendMedia(_request: SendMediaRequest): Promise<SendResult> {
    throw new Error('sendMedia nao entra neste caso de uso')
  }

  readInbound(): never {
    throw new Error('readInbound nao entra neste caso de uso')
  }
}

class InMemoryWhatsappConsent implements WhatsappConsentReader {
  private readonly mapa = new Map<string, WhatsappConsent>()

  registrar(customerId: string, consent: WhatsappConsent): void {
    this.mapa.set(customerId, consent)
  }

  async of(_companyId: string, customerId: string): Promise<WhatsappConsent> {
    return this.mapa.get(customerId) ?? { optedInAt: null, optedOutAt: null }
  }
}

async function cenario(
  over: {
    readonly comDivida?: boolean
    readonly comConsentimento?: boolean
    readonly optedOut?: boolean
    readonly semTelefone?: boolean
    readonly outraEmpresa?: boolean
  } = {},
) {
  const customers = new InMemoryCustomerRepository()
  const receivables = new InMemoryReceivables()
  const messages = new FakeMessageSender()
  const consents = new InMemoryWhatsappConsent()

  const cliente = await customers.create({
    companyId: 'emp-1',
    name: 'Joao',
    ...(over.semTelefone === true ? {} : { phone: '11988887777' }),
    createdBy: 'usr-1',
    createdAt: AGORA,
  })

  if (over.comConsentimento !== false && over.optedOut !== true) {
    consents.registrar(cliente.id, { optedInAt: ACEITE, optedOutAt: null })
  }
  if (over.optedOut === true) {
    consents.registrar(cliente.id, { optedInAt: ACEITE, optedOutAt: AGORA })
  }

  if (over.comDivida !== false) {
    receivables.adicionar(over.outraEmpresa === true ? 'emp-2' : 'emp-1', {
      dueDate: '2026-09-01',
      customerId: cliente.id,
      customerName: 'Joao',
      description: 'Fiado',
      amountCents: 5_000,
    })
  }

  return { customers, receivables, messages, consents, cliente }
}

describe('a cobranca do Buddy conta como uso — NR-413', () => {
  it('enviada e recusada pelo WhatsApp sao eventos diferentes', async () => {
    const d = await cenario()
    const usage = new InMemoryUsage()
    const cobrar = () =>
      sendCustomerCharge({ ...d, usage }, contexto(), { customerId: d.cliente.id })

    await cobrar()
    d.messages.recusa = {
      status: 'rejected',
      reason: 'invalid_number',
      message: 'numero invalido',
    }
    await cobrar().catch(() => undefined)

    expect(await usage.names()).toEqual(['charge_sent', 'charge_declined'])
  })

  it('sem autorizacao nada foi enviado, e nada conta', async () => {
    const d = await cenario({ comConsentimento: false })
    const usage = new InMemoryUsage()
    await expect(
      sendCustomerCharge({ ...d, usage }, contexto(), { customerId: d.cliente.id }),
    ).rejects.toThrow()
    expect(await usage.names()).toEqual([])
  })
})

describe('sendCustomerCharge — US-052 / RF-107', () => {
  it('com divida e consentimento envia valor, vencimento e origem', async () => {
    const d = await cenario()

    const r = await sendCustomerCharge(d, contexto(), { customerId: d.cliente.id })

    expect(r).toEqual({
      status: 'sent',
      customerName: 'Joao',
      amountCents: 5_000,
      to: '5511988887777',
    })
    expect(d.messages.enviadas).toHaveLength(1)
    const pedido = d.messages.enviadas[0]
    expect(pedido?.consent).toEqual({
      basis: 'customer_opt_in',
      recordedAt: ACEITE.toISOString(),
    })
    expect(pedido?.body).toBe(
      textoDaCobrancaAoCliente({
        customerName: 'Joao',
        titulos: [{ amountCents: 5_000, dueDate: '2026-09-01', description: 'Fiado' }],
      }),
    )
    expect(pedido?.body).toContain('R$')
    expect(pedido?.body).toContain('01/09')
    expect(pedido?.body).toContain('Fiado')
    expect(pedido?.idempotencyKey).toBe('charge:req-cobranca-1')
  })

  /* Ate a NR-271 a parcela do cartao entrava: quem comprou no credito recebia
     uma cobranca do que ja tinha pago na maquininha. */
  it('parcela de cartao nao e divida do cliente e nao entra na mensagem', async () => {
    const d = await cenario()
    d.receivables.adicionar('emp-1', {
      dueDate: '2026-09-20',
      customerId: d.cliente.id,
      description: `${PREFIXO_RECEBIVEL_DE_CARTAO}credito 1/3`,
      amountCents: 90_000,
    })

    const r = await sendCustomerCharge(d, contexto(), { customerId: d.cliente.id })

    expect(r).toMatchObject({ status: 'sent', amountCents: 5_000 })
    expect(d.messages.enviadas[0]?.body).not.toMatch(/900|credito/)
  })

  it('fica a data e o canal em cada titulo cobrado — RF-069', async () => {
    const d = await cenario()

    await sendCustomerCharge({ ...d, chargeLog: d.receivables }, contexto(), {
      customerId: d.cliente.id,
    })

    const [titulo] = await d.receivables.list('emp-1', { status: ['open'] })
    expect(titulo).toMatchObject({
      lastChargedAt: AGORA.toISOString(),
      lastChargeChannel: 'whatsapp_eibuddy',
    })
  })

  it('envio recusado nao conta como cobranca', async () => {
    const d = await cenario()
    d.messages.recusa = {
      status: 'rejected',
      reason: 'not_on_whatsapp',
      message: 'Numero sem WhatsApp.',
    }

    const r = await sendCustomerCharge({ ...d, chargeLog: d.receivables }, contexto(), {
      customerId: d.cliente.id,
    })

    expect(r.status).toBe('rejected')
    const [titulo] = await d.receivables.list('emp-1', { status: ['open'] })
    expect(titulo?.lastChargedAt).toBeNull()
  })

  /* A mensagem ja saiu: dizer "nao consegui" faria o lojista cobrar de novo. */
  it('falha ao registrar nao vira falha do envio', async () => {
    const d = await cenario()
    const chargeLog = { recordCharge: () => Promise.reject(new Error('banco fora')) }

    const r = await sendCustomerCharge({ ...d, chargeLog }, contexto(), {
      customerId: d.cliente.id,
    })

    expect(r.status).toBe('sent')
  })

  it('a mensagem diz de que loja e', async () => {
    const d = await cenario()
    const companies = { findById: async () => ({ tradeName: 'Mercado Silva' }) as never }

    await sendCustomerCharge({ ...d, companies }, contexto(), { customerId: d.cliente.id })

    expect(d.messages.enviadas[0]?.body).toContain('Quem fala é Mercado Silva.')
  })

  it('resolve o cliente pelo telefone', async () => {
    const d = await cenario()

    const r = await sendCustomerCharge(d, contexto(), { phone: '11988887777' })

    expect(r.status).toBe('sent')
    expect(d.messages.enviadas).toHaveLength(1)
  })

  it('sem divida informa e nao envia', async () => {
    const d = await cenario({ comDivida: false })

    const r = await sendCustomerCharge(d, contexto(), { customerId: d.cliente.id })

    expect(r).toEqual({ status: 'nothing_to_charge', customerName: 'Joao' })
    expect(d.messages.enviadas).toHaveLength(0)
  })

  it('recebivel liquidado nao gera cobranca', async () => {
    const d = await cenario({ comDivida: false })
    d.receivables.adicionar('emp-1', {
      dueDate: '2026-09-01',
      customerId: d.cliente.id,
      customerName: 'Joao',
      status: 'settled',
      settledAmountCents: 5_000,
      amountCents: 5_000,
    })

    const r = await sendCustomerCharge(d, contexto(), { customerId: d.cliente.id })

    expect(r.status).toBe('nothing_to_charge')
    expect(d.messages.enviadas).toHaveLength(0)
  })

  it('sem consentimento recusa e nao envia — RF-070', async () => {
    const d = await cenario({ comConsentimento: false })

    try {
      await sendCustomerCharge(d, contexto(), { customerId: d.cliente.id })
      expect.fail('deveria ter recusado')
    } catch (erro) {
      expect(isAppError(erro) && erro.code).toBe('FORBIDDEN')
      expect((erro as Error).message).toMatch(/autorizou mensagens/i)
    }
    expect(d.messages.enviadas).toHaveLength(0)
  })

  it('opt-out recusa mesmo com aceite anterior', async () => {
    const d = await cenario({ optedOut: true })

    try {
      await sendCustomerCharge(d, contexto(), { customerId: d.cliente.id })
      expect.fail('deveria ter recusado')
    } catch (erro) {
      expect(isAppError(erro) && erro.code).toBe('FORBIDDEN')
      expect((erro as Error).message).toMatch(/não receber mensagens/i)
    }
    expect(d.messages.enviadas).toHaveLength(0)
  })

  it('cliente de outra loja nao aparece', async () => {
    const d = await cenario()

    try {
      await sendCustomerCharge(d, contexto({ companyId: 'emp-2' }), { customerId: d.cliente.id })
      expect.fail('deveria ter recusado')
    } catch (erro) {
      expect(isAppError(erro) && erro.code).toBe('NOT_FOUND')
    }
    expect(d.messages.enviadas).toHaveLength(0)
  })

  it('divida de outra loja nao e cobrada', async () => {
    const d = await cenario({ outraEmpresa: true })

    const r = await sendCustomerCharge(d, contexto(), { customerId: d.cliente.id })

    expect(r.status).toBe('nothing_to_charge')
    expect(d.messages.enviadas).toHaveLength(0)
  })

  it('accountant nao dispara cobranca', async () => {
    const d = await cenario()

    try {
      await sendCustomerCharge(d, contexto({ role: 'accountant' }), { customerId: d.cliente.id })
      expect.fail('deveria ter recusado')
    } catch (erro) {
      expect(isAppError(erro) && erro.code).toBe('FORBIDDEN')
    }
    expect(d.messages.enviadas).toHaveLength(0)
  })

  it('preserva idempotencyKey do contexto', async () => {
    const d = await cenario()

    await sendCustomerCharge(d, contexto({ idempotencyKey: 'agent:req-cobranca-1' }), {
      customerId: d.cliente.id,
    })

    expect(d.messages.enviadas[0]?.idempotencyKey).toBe('agent:req-cobranca-1')
  })
})

type Gateway = NonNullable<SendCustomerChargeDeps['gateway']>

describe('link de pagamento na cobranca — RF-068', () => {
  const gatewayQueResponde = (url = 'https://www.asaas.com/c/link_1') =>
    ({
      createPaymentLink: async () => ({
        linkId: 'link_1',
        externalReference: 'req-cobranca-1',
        status: 'pending' as const,
        amountCents: 5_000,
        url,
        dueDate: null,
      }),
    }) as unknown as NonNullable<SendCustomerChargeDeps['gateway']>

  it('poe o link na mensagem e no resultado quando ha gateway', async () => {
    const d = await cenario()

    const r = await sendCustomerCharge({ ...d, gateway: gatewayQueResponde() }, contexto(), {
      customerId: d.cliente.id,
    })

    expect(r.status).toBe('sent')
    if (r.status !== 'sent') return
    expect(r.paymentLinkUrl).toBe('https://www.asaas.com/c/link_1')
    expect(d.messages.enviadas[0]?.body).toContain('https://www.asaas.com/c/link_1')
  })

  it('sem gateway a cobranca sai igual, so sem link', async () => {
    const d = await cenario()

    const r = await sendCustomerCharge(d, contexto(), { customerId: d.cliente.id })

    expect(r.status).toBe('sent')
    if (r.status !== 'sent') return
    expect(r.paymentLinkUrl).toBeUndefined()
    expect(d.messages.enviadas).toHaveLength(1)
  })

  /*
   * O lojista pediu para cobrar. O link e facilidade em cima disso — trocar
   * "mensagem sem link" por "nenhuma mensagem" pioraria o resultado para
   * proteger um detalhe.
   */
  it('provedor fora do ar nao derruba a cobranca', async () => {
    const d = await cenario()
    const quebrado = {
      createPaymentLink: async () => {
        throw new Error('Asaas fora do ar')
      },
    } as unknown as NonNullable<SendCustomerChargeDeps['gateway']>

    const r = await sendCustomerCharge({ ...d, gateway: quebrado }, contexto(), {
      customerId: d.cliente.id,
    })

    expect(r).toMatchObject({ status: 'sent', hasLinkFailed: true })
    if (r.status !== 'sent') return
    expect(r.paymentLinkUrl).toBeUndefined()
    expect(d.messages.enviadas).toHaveLength(1)
    expect(d.messages.enviadas[0]?.body).not.toMatch(/pagar por aqui/)
  })

  it('a falha chega ao time com a loja e o pedido, sem nada do cliente — NR-439', async () => {
    const d = await cenario()
    const cause = new Error('Asaas fora do ar')
    const gateway = { createPaymentLink: () => Promise.reject(cause) } as unknown as Gateway
    const failures: unknown[][] = []

    await sendCustomerCharge(
      { ...d, gateway, onPaymentLinkFailure: (...failure) => failures.push(failure) },
      contexto(),
      { customerId: d.cliente.id },
    )

    const externalReference = 'emp-1:req-cobranca-1'
    expect(failures).toEqual([
      [{ companyId: 'emp-1', requestId: 'req-cobranca-1', externalReference }, cause],
    ])
    expect(JSON.stringify(failures)).not.toMatch(/Joao|11988887777/)
  })

  /** Guarda o que foi escrito e em que ordem, como o banco guardaria. */
  function chargesInMemory(steps: string[]) {
    const saved = new Map<string, { titles: string[]; url: string | null }>()
    const charges: CustomerChargeRepository = {
      registrar: async ({ externalReference, titulos }) => {
        steps.push('registrar')
        saved.set(externalReference, { titles: titulos.map((t) => t.receivableId), url: null })
      },
      saveLink: async ({ externalReference, checkoutUrl }) => {
        steps.push('saveLink')
        const charge = saved.get(externalReference)
        if (charge !== undefined) charge.url = checkoutUrl
      },
      porReferencia: async () => undefined,
      marcarPaga: async () => undefined,
    }
    return { charges, saved }
  }

  it('grava a cobranca antes de pedir o link, e o link depois — NR-439', async () => {
    const d = await cenario()
    const steps: string[] = []
    const { charges, saved } = chargesInMemory(steps)
    const real = gatewayQueResponde()
    const gateway = {
      createPaymentLink: (r: never) => {
        steps.push('createPaymentLink')
        return real.createPaymentLink(r)
      },
    } as unknown as Gateway

    await sendCustomerCharge({ ...d, gateway, charges }, contexto(), { customerId: d.cliente.id })

    expect(steps).toEqual(['registrar', 'createPaymentLink', 'saveLink'])
    const [titulo] = await d.receivables.list('emp-1', { status: ['open'] })
    expect([...saved.values()]).toEqual([
      { titles: [titulo?.id], url: 'https://www.asaas.com/c/link_1' },
    ])
  })

  it('o provedor cria o link e a resposta se perde: a cobranca ja existe — NR-439', async () => {
    const d = await cenario()
    const { charges, saved } = chargesInMemory([])
    const gateway = {
      createPaymentLink: () => Promise.reject(new Error('fetch failed')),
    } as unknown as Gateway
    const cobrar = (requestId: string) =>
      sendCustomerCharge({ ...d, gateway, charges }, contexto({ requestId }), {
        customerId: d.cliente.id,
      })

    await cobrar('req-1')
    await cobrar('req-2')

    /* Os dois links que podem existir la fora levam ao titulo. */
    expect([...saved.keys()]).toEqual(['emp-1:req-1', 'emp-1:req-2'])
    expect([...saved.values()].every(({ titles }) => titles.length === 1)).toBe(true)
  })

  it('sem conseguir gravar a cobranca, nao pede link nem envia', async () => {
    const d = await cenario()
    const steps: string[] = []
    const { charges } = chargesInMemory(steps)
    const semBanco = { ...charges, registrar: () => Promise.reject(new Error('banco fora')) }

    await expect(
      sendCustomerCharge({ ...d, gateway: gatewayQueResponde(), charges: semBanco }, contexto(), {
        customerId: d.cliente.id,
      }),
    ).rejects.toThrow('banco fora')
    expect(d.messages.enviadas).toHaveLength(0)
  })

  it('o vencimento do link e o titulo mais proximo, nao o mais distante', async () => {
    const d = await cenario()
    d.receivables.adicionar('emp-1', {
      dueDate: '2026-12-30',
      customerId: d.cliente.id,
      customerName: 'Joao',
      description: 'Outro fiado',
      amountCents: 1_000,
    })
    const pedidos: { dueDate?: string }[] = []
    const espiao = {
      createPaymentLink: async (p: { dueDate?: string }) => {
        pedidos.push(p)
        return {
          linkId: 'l',
          externalReference: 'r',
          status: 'pending',
          amountCents: 1,
          url: 'https://x/y',
          dueDate: null,
        }
      },
    } as unknown as NonNullable<SendCustomerChargeDeps['gateway']>

    await sendCustomerCharge({ ...d, gateway: espiao }, contexto(), { customerId: d.cliente.id })

    expect(pedidos[0]?.dueDate).toBe('2026-09-01')
  })
})

describe('sem quem mande a mensagem — NR-436, TRI-030', () => {
  const gateway = {
    createPaymentLink: async () => ({ linkId: 'link_1', url: 'https://www.asaas.com/c/link_1' }),
  } as unknown as Gateway

  it('diz que nao foi enviada, e devolve o link para a loja mandar', async () => {
    const { messages: _, ...d } = await cenario()

    const r = await sendCustomerCharge({ ...d, gateway }, contexto(), { customerId: d.cliente.id })

    expect(r).toEqual({
      status: 'not_delivered',
      customerName: 'Joao',
      amountCents: 5_000,
      paymentLinkUrl: 'https://www.asaas.com/c/link_1',
    })
  })

  it('nao conta como cobranca enviada nem marca o titulo como cobrado', async () => {
    const { messages: _, ...d } = await cenario()
    const usage = new InMemoryUsage()

    await sendCustomerCharge({ ...d, gateway, usage, chargeLog: d.receivables }, contexto(), {
      customerId: d.cliente.id,
    })

    expect(await usage.names()).toEqual([])
    const [titulo] = await d.receivables.list('emp-1', { status: ['open'] })
    expect(titulo).toMatchObject({ lastChargedAt: null, lastChargeChannel: null })
  })

  it('avisa quando tambem ficou sem link, e nada promete sem conta de recebimento', async () => {
    const { messages: _, ...d } = await cenario()
    const quebrado = { createPaymentLink: () => Promise.reject(new Error('fora')) }
    const cobrar = (deps: Partial<SendCustomerChargeDeps>) =>
      sendCustomerCharge({ ...d, ...deps }, contexto(), { customerId: d.cliente.id })

    const semLink = { status: 'not_delivered', customerName: 'Joao', amountCents: 5_000 }
    expect(await cobrar({ gateway: quebrado as unknown as Gateway })).toEqual({
      ...semLink,
      hasLinkFailed: true,
    })
    expect(await cobrar({})).toEqual(semLink)
  })

  it('as recusas continuam valendo: sem divida e sem autorizacao', async () => {
    const { messages: _, ...semDivida } = await cenario({ comDivida: false })
    const r = await sendCustomerCharge(semDivida, contexto(), {
      customerId: semDivida.cliente.id,
    })
    expect(r.status).toBe('nothing_to_charge')

    const { messages: __, ...semAceite } = await cenario({ comConsentimento: false })
    await expect(
      sendCustomerCharge(semAceite, contexto(), { customerId: semAceite.cliente.id }),
    ).rejects.toThrow(/autorizou mensagens/i)
  })
})
