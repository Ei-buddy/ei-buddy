import type { Role } from '@na-regua/contracts'
import { describe, expect, it } from 'vitest'
import type { ExecutionContext } from '../context.js'
import { InMemoryCustomerRepository } from '../registration/fakes.js'
import { PREFIXO_RECEBIVEL_DE_CARTAO } from '@na-regua/contracts'
import { textoDaCobrancaAoCliente, type WhatsappConsent } from './cobranca-do-cliente.js'
import { InMemoryUsage } from '../usage/fakes.js'
import { InMemoryReceivables } from './fakes.js'
import { prepareManualCharge, recordManualCharge } from './manual-charge.js'

const AGORA = new Date('2026-12-22T14:32:00.000Z')
const ACEITOU: WhatsappConsent = { optedInAt: new Date('2026-01-15'), optedOutAt: null }

const contexto = (sobre: Partial<ExecutionContext> = {}): ExecutionContext => ({
  companyId: 'emp-1',
  userId: 'usr-1',
  role: 'owner' as Role,
  channel: 'app',
  requestId: 'req-1',
  now: AGORA,
  ...sobre,
})

async function cenario(consentimento: WhatsappConsent = ACEITOU, phone?: string | null) {
  const customers = new InMemoryCustomerRepository()
  const receivables = new InMemoryReceivables()
  const cliente = await customers.create({
    companyId: 'emp-1',
    name: 'Joana',
    ...(phone === null ? {} : { phone: '11988887777' }),
    createdBy: 'usr-1',
    createdAt: AGORA,
  })
  const fiado = receivables.adicionar('emp-1', {
    dueDate: '2026-12-01',
    customerId: cliente.id,
    description: 'Fiado',
    amountCents: 5_000,
  })
  const pedido = receivables.adicionar('emp-1', {
    dueDate: '2027-01-10',
    customerId: cliente.id,
    description: 'Pedido 42',
    amountCents: 8_000,
    settledAmountCents: 3_000,
    status: 'partially_settled',
  })
  receivables.adicionar('emp-1', {
    dueDate: '2027-01-15',
    customerId: cliente.id,
    description: `${PREFIXO_RECEBIVEL_DE_CARTAO}credito 1/2`,
    amountCents: 70_000,
  })
  const deps = {
    customers,
    receivables,
    chargeLog: receivables,
    consents: { of: async () => consentimento },
    companies: { findById: async () => ({ tradeName: 'Mercado Silva' }) as never },
  }
  return { deps, receivables, cliente, fiado, pedido }
}

describe('a cobranca pela conversa conta como uso — NR-413', () => {
  it('o segundo toque nao conta; cobrar de novo mais tarde conta', async () => {
    const c = await cenario()
    const usage = new InMemoryUsage()
    const cobrar = (segundos: number) =>
      recordManualCharge(
        { ...c.deps, usage },
        contexto({ now: new Date(AGORA.getTime() + segundos * 1_000) }),
        c.cliente.id,
        { receivableIds: [c.fiado.id] },
      )

    await cobrar(0)
    await cobrar(2)
    expect(await usage.names()).toEqual(['charge_sent'])

    await cobrar(3_600)
    expect(await usage.names()).toEqual(['charge_sent', 'charge_sent'])
  })

  it('titulo que nao esta mais em aberto: recusa, e nada conta', async () => {
    const c = await cenario()
    const usage = new InMemoryUsage()
    await expect(
      recordManualCharge({ ...c.deps, usage }, contexto(), c.cliente.id, {
        receivableIds: ['ja-pago'],
      }),
    ).rejects.toThrow()
    expect(await usage.names()).toEqual([])
  })
})

describe('prepareManualCharge — US-033', () => {
  it('traz tudo o que o cliente deve, menos a parcela do cartao', async () => {
    const c = await cenario()

    const r = await prepareManualCharge(c.deps, contexto(), c.cliente.id)

    expect(r).toMatchObject({
      customerName: 'Joana',
      phone: '11988887777',
      receivableIds: [c.fiado.id, c.pedido.id],
      /* 50,00 do fiado + 50,00 que faltam do pedido. */
      totalCents: 10_000,
      lastChargedAt: null,
      lastChargeChannel: null,
    })
    expect(r.text).toContain('Quem fala é Mercado Silva.')
    expect(r.text).toContain('01/12/2026 (Fiado)')
    expect(r.text).toContain('10/01/2027 (Pedido 42)')
    expect(r.text).toMatch(/Total: R\$\s100,00/)
    expect(r.text).not.toMatch(/credito|700/)
  })

  it('um titulo so: a mensagem fala dele e de mais nada', async () => {
    const c = await cenario()

    const r = await prepareManualCharge(c.deps, contexto(), c.cliente.id, {
      receivableId: c.pedido.id,
    })

    expect(r.receivableIds).toEqual([c.pedido.id])
    expect(r.text).toContain('Pedido 42')
    expect(r.text).not.toMatch(/Fiado|Total/)
  })

  it('avisa quando ja cobrou, com a data mais recente', async () => {
    const c = await cenario()
    const ontem = new Date('2026-12-21T09:00:00.000Z')
    await c.receivables.recordCharge({
      companyId: 'emp-1',
      receivableIds: [c.fiado.id],
      channel: 'whatsapp_eibuddy',
      at: ontem,
    })

    const r = await prepareManualCharge(c.deps, contexto(), c.cliente.id)

    expect(r.lastChargedAt).toBe(ontem.toISOString())
    expect(r.lastChargeChannel).toBe('whatsapp_eibuddy')
  })

  it.each([
    [{ optedInAt: null, optedOutAt: null }, /ainda não autorizou.*ficha/i],
    [{ optedInAt: null, optedOutAt: AGORA }, /pediu para não receber/i],
  ])('sem consentimento nao ha mensagem para mandar — RF-070', async (consentimento, motivo) => {
    const c = await cenario(consentimento)
    await expect(prepareManualCharge(c.deps, contexto(), c.cliente.id)).rejects.toThrow(motivo)
  })

  it('sem telefone, sem nada em aberto e de outra loja: cada um com o seu motivo', async () => {
    const semTelefone = await cenario(ACEITOU, null)
    await expect(
      prepareManualCharge(semTelefone.deps, contexto(), semTelefone.cliente.id),
    ).rejects.toThrow(/telefone/)

    const c = await cenario()
    await expect(
      prepareManualCharge(c.deps, contexto(), c.cliente.id, { receivableId: 'outro' }),
    ).rejects.toThrow(/nada em aberto/i)
    await expect(
      prepareManualCharge(c.deps, contexto({ companyId: 'emp-2' }), c.cliente.id),
    ).rejects.toThrow(/não encontrado/)
  })

  it('contador nao cobra', async () => {
    const c = await cenario()
    await expect(
      prepareManualCharge(c.deps, contexto({ role: 'accountant' }), c.cliente.id),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })
})

describe('recordManualCharge — RF-069', () => {
  it('carimba so os titulos da mensagem', async () => {
    const c = await cenario()

    const r = await recordManualCharge(c.deps, contexto(), c.cliente.id, {
      receivableIds: [c.fiado.id],
    })

    expect(r).toEqual({ lastChargedAt: AGORA.toISOString(), lastChargeChannel: 'whatsapp_loja' })
    const lista = await c.receivables.list('emp-1', { status: ['open', 'partially_settled'] })
    expect(lista.find((t) => t.id === c.fiado.id)?.lastChargedAt).toBe(AGORA.toISOString())
    expect(lista.find((t) => t.id === c.pedido.id)?.lastChargedAt).toBeNull()
  })

  it('titulo de outro cliente nao e carimbado', async () => {
    const c = await cenario()
    const alheio = c.receivables.adicionar('emp-1', { dueDate: '2026-12-01', customerId: 'cli-x' })

    await expect(
      recordManualCharge(c.deps, contexto(), c.cliente.id, { receivableIds: [alheio.id] }),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    const lista = await c.receivables.list('emp-1', { status: ['open'] })
    expect(lista.find((t) => t.id === alheio.id)?.lastChargedAt).toBeNull()
  })
})

describe('textoDaCobrancaAoCliente', () => {
  it('uma frase so, com valor, vencimento e origem', () => {
    expect(
      textoDaCobrancaAoCliente({
        customerName: 'Joana',
        storeName: 'Mercado Silva',
        titulos: [{ amountCents: 5_000, dueDate: '2026-12-01', description: 'Fiado' }],
        paymentLinkUrl: 'https://pagar.exemplo/abc',
      }).replace(/\u00a0/g, ' '),
    ).toBe(
      'Olá, Joana! Quem fala é Mercado Silva. Passando para lembrar do valor em aberto de ' +
        'R$ 50,00 com vencimento em 01/12/2026 (Fiado). ' +
        'Se preferir, dá para pagar por aqui: https://pagar.exemplo/abc\n' +
        'Qualquer dúvida, é só responder por aqui.',
    )
  })
})
