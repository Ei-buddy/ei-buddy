import { createFakeSubscriptionProvider } from '@na-regua/billing'
import { describe, expect, it } from 'vitest'
import { type EnsaioDeps, ensaiarMensalidade } from './ensaio-da-mensalidade.js'

/**
 * O ensaio da mensalidade — NR-268. Contra o Asaas de verdade ele roda no
 * servidor; aqui se prova que ele CONFERE: cada passo tem de reprovar quando a
 * resposta vem errada, senao o ensaio passaria sempre.
 */

const ID = '5f0f3c1e-8a7b-4c2d-9e1f-a1b2c3d4e5f6'

function mundo(over: Partial<EnsaioDeps> = {}) {
  const provider = createFakeSubscriptionProvider()
  const chamadas: string[] = []
  let webhook = false
  const deps: EnsaioDeps = {
    ambiente: 'sandbox',
    provider,
    conta: {
      garantirWebhook: async (e) => {
        chamadas.push(`webhook ${e.authToken}`)
        const desfecho = webhook ? 'atualizado' : 'criado'
        webhook = true
        return { desfecho, estavaParado: false }
      },
      removerWebhook: async () => {
        const havia = webhook
        webhook = false
        return havia
      },
      simularPagamento: async (id) => provider.pagarFatura(id),
    },
    novoId: () => ID,
    agora: () => new Date('2026-12-22T12:00:00Z'),
    esperar: async () => {},
    ...over,
  }
  return { deps, chamadas, temWebhook: () => webhook }
}

const niveis = (r: Awaited<ReturnType<typeof ensaiarMensalidade>>) =>
  r.map((a) => `${a.nivel} ${a.titulo.replace('Ensaio: ', '')}`)

describe('ensaio da mensalidade', () => {
  it('percorre o ciclo inteiro e nao deixa webhook para tras', async () => {
    const m = mundo()
    const r = await ensaiarMensalidade(m.deps)
    expect(r.filter((a) => a.nivel === 'erro')).toEqual([])
    expect(niveis(r)).toEqual([
      'ok assinar',
      'ok fatura com Pix',
      'ok cupom na primeira fatura',
      'ok troca de plano',
      'ok pagamento',
      'ok webhook',
      'ok cancelar',
    ])
    expect(m.temWebhook()).toBe(false)
  })

  it('o token do webhook tem a forma que o Asaas aceita', async () => {
    const m = mundo()
    await ensaiarMensalidade(m.deps)
    const token = m.chamadas[0]!.replace('webhook ', '')
    expect(token.length).toBeGreaterThanOrEqual(32)
    expect(token).not.toMatch(/\d|\s|(.)\1\1/)
  })

  it('recusa chave de producao antes de qualquer chamada', async () => {
    const m = mundo({ ambiente: 'producao' })
    const r = await ensaiarMensalidade(m.deps)
    expect(niveis(r)).toEqual(['erro Ensaio da mensalidade'])
    expect(m.chamadas).toEqual([])
  })

  it('resposta errada reprova o passo, e o que foi criado e cancelado mesmo assim', async () => {
    const base = mundo()
    const cancelados: string[] = []
    const provider: EnsaioDeps['provider'] = {
      createSubscription: (r) => base.deps.provider.createSubscription(r),
      ensureCustomer: (r) => base.deps.provider.ensureCustomer(r),
      readWebhook: (c, s) => base.deps.provider.readWebhook(c, s),
      invoiceStatus: async () => ({ status: 'pending', dueDate: null }),
      referenceOf: (id) => base.deps.provider.referenceOf(id),
      settledInvoices: (id) => base.deps.provider.settledInvoices(id),
      discountFirstInvoice: async () => {
        throw new Error('HTTP 400')
      },
      changePlan: async () => {},
      openInvoice: async (id) => {
        const f = await base.deps.provider.openInvoice(id)
        return f === null ? null : { ...f, pix: null }
      },
      cancelSubscription: async (r) => {
        cancelados.push(r.providerSubscriptionId)
        await base.deps.provider.cancelSubscription(r)
      },
    }
    const r = await ensaiarMensalidade({ ...base.deps, provider })
    expect(niveis(r)).toEqual([
      'ok assinar',
      'erro fatura com Pix',
      'erro cupom na primeira fatura',
      'erro troca de plano',
      'erro pagamento',
      'ok webhook',
      'ok cancelar',
    ])
    expect(r[1]?.detalhe).toContain('sem QR do Pix')
    expect(cancelados.length).toBe(2)
  })
})
