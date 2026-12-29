import { afterEach, describe, expect, it, vi } from 'vitest'
import { InMemoryConfirmations } from './confirmations.js'
import { createAgentRuntime } from './create-runtime.js'
import { whatsappConversationKey } from './format.js'
import { processMessage } from './process-message.js'
import { amountsIn, contradictsProposal } from './proposal-amounts.js'
import { criarLojaDeTeste } from './test-support/loja-de-teste.js'
import { roteiroDoModelo, type EtapaRoteirizada } from './test-support/mock-model.js'

describe('os valores de um texto', () => {
  it.each([
    ['Total de R$ 45,00.', [4_500]],
    ['Total: **R$45**', [4_500]],
    ['R$ 1.234,56 e R$ 1234,5', [123_456, 123_450]],
    ['deu 40 reais, com 5,50 reais de troco', [4_000, 550]],
    ['2 cafés para o dia 29/12, às 14:30', []],
  ])('%s', (text, cents) => {
    expect(amountsIn(text)).toEqual(cents)
  })
})

describe('o texto contra a proposta', () => {
  const SUMMARY =
    '2x Café a R$ 25,00; pagamento: dinheiro R$ 100,00; desconto: R$ 5,00; total: R$ 45,00; troco: R$ 55,00'
  const known = new Set([2_500, 10_000, 500, 4_500, 5_500, 5_000])

  it.each([
    'São 2 cafés a R$ 25,00, com R$ 5,00 de desconto. Total R$ 45,00 e troco de R$ 55,00. Posso?',
    'Vou lançar 2 cafés no dinheiro. Posso confirmar?',
    'Troco para R$ 100,00: são R$ 55,00. Confirma?',
  ])('aceita: %s', (text) => {
    expect(contradictsProposal(text, SUMMARY, known)).toBe(false)
  })

  it.each([
    ['valor que ninguém devolveu', 'Fica R$ 40,00. Posso?'],
    ['total sem o desconto, que é um valor conhecido', '2 cafés, total de R$ 50,00. Posso?'],
    ['troco errado', 'Total R$ 45,00 e troco de R$ 45,00. Posso?'],
  ])('recusa: %s', (_case, text) => {
    expect(contradictsProposal(text, SUMMARY, known)).toBe(true)
  })
})

describe('a proposta que ela lê — TRI-101', () => {
  const sale: EtapaRoteirizada = {
    tool: 'create_sale',
    args: { items: [{ productId: 'café', quantity: 2 }], payments: [{ method: 'pix' }] },
  }

  async function ask(...steps: EtapaRoteirizada[]) {
    const store = criarLojaDeTeste()
    const confirmations = new InMemoryConfirmations()
    const runtime = createAgentRuntime({
      model: roteiroDoModelo(steps).modelo,
      useCases: store.useCases,
      confirmations,
      peers: { resolve: async () => ({ companyId: 'emp-A', userId: 'user-A', role: 'owner' }) },
    })
    const now = new Date('2026-12-29T12:00:00.000Z')
    const reply = await processMessage(runtime, {
      text: 'vendi 2 cafés no pix',
      requestId: 'req-1',
      now,
      sentAt: now,
      channel: 'whatsapp',
      peer: '5511999990000',
    })
    const pending = await confirmations.getOpen(
      'emp-A',
      whatsappConversationKey('emp-A', '5511999990000'),
      now,
    )
    return { reply, pending }
  }

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('o modelo erra o total: ela lê o que vai ser gravado, e a proposta segue aberta', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { reply, pending } = await ask(sale, { texto: '2 cafés, total de R$ 40,00. Posso?' })

    expect(reply.kind).toBe('confirmation')
    expect(reply.text).toMatch(/total: R\$\s50,00/)
    expect(reply.text).not.toContain('40,00')
    expect(reply.confirmationId).toBeDefined()
    expect(reply.confirmationId).toBe(pending?.id)
    /* O log diz que aconteceu, sem o que ela falou nem o valor. */
    expect(warn).toHaveBeenCalledOnce()
    expect(String(warn.mock.calls[0])).not.toMatch(/40|café/)
  })

  it('o modelo acerta: o texto dele fica como está', async () => {
    const text = 'Fechou! 2 cafés no pix, total de R$ 50,00. Posso lançar?'
    expect((await ask(sale, { texto: text })).reply).toMatchObject({ kind: 'confirmation', text })
  })

  it('a resposta traz também um valor consultado no mesmo turno: fica como está', async () => {
    const text = 'O café sai a R$ 25,00 e tem 12 no estoque. Lanço 2 no pix, total R$ 50,00?'
    const consult: EtapaRoteirizada = { tool: 'check_stock', args: { query: 'café' } }
    expect((await ask(consult, sale, { texto: text })).reply.text).toBe(text)
  })
})
