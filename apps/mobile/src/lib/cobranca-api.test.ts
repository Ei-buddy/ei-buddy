import { chargeChannelSchema } from '@na-regua/contracts'
import { describe, expect, it, vi } from 'vitest'
import {
  cobradoHoje,
  conversaComACobranca,
  daParaCobrar,
  descreverUltimaCobranca,
  type RascunhoDaCobranca,
  ROTULO_DO_CANAL,
} from './cobranca-api'

vi.mock('./api', () => ({ chamarApi: vi.fn() }))

const AGORA = new Date(2026, 11, 22, 20, 0)

const rascunho = (phone: string): RascunhoDaCobranca => ({
  customerId: 'c1',
  customerName: 'Joana',
  phone,
  text: 'Olá, Joana!\nTotal: R$ 50,00 & juros',
  receivableIds: ['t1'],
  totalCents: 5_000,
  lastChargedAt: null,
  lastChargeChannel: null,
})

describe('cobrar pelo app — US-033', () => {
  it('a conversa abre no numero do cliente, com a mensagem inteira', () => {
    const url = conversaComACobranca(rascunho('11988887777'))!
    expect(url.startsWith('https://wa.me/5511988887777?text=')).toBe(true)
    /* `&` e quebra de linha sem escape cortariam a mensagem no meio. */
    expect(new URL(url).searchParams.get('text')).toBe('Olá, Joana!\nTotal: R$ 50,00 & juros')
    expect(conversaComACobranca(rascunho('123'))).toBeNull()
  })

  it('parcela de cartao, venda sem cliente e titulo pago nao se cobram', () => {
    const titulo = { customerId: 'c1', description: 'Fiado', status: 'open' }
    expect(daParaCobrar(titulo)).toBe(true)
    expect(daParaCobrar({ ...titulo, description: 'Cartao de debito' })).toBe(false)
    expect(daParaCobrar({ ...titulo, customerId: null })).toBe(false)
    expect(daParaCobrar({ ...titulo, status: 'settled' })).toBe(false)
  })

  it('diz quando e por onde cobrou, no dia de quem esta olhando — RF-069', () => {
    const cobrado = new Date(2026, 11, 22, 9, 5).toISOString()
    expect(
      descreverUltimaCobranca(
        { lastChargedAt: cobrado, lastChargeChannel: 'whatsapp_loja' },
        AGORA,
      ),
    ).toBe('Cobrado hoje às 09:05 pelo WhatsApp da loja')
    expect(descreverUltimaCobranca({ lastChargedAt: null, lastChargeChannel: null })).toBeNull()
    expect(cobradoHoje(cobrado, AGORA)).toBe(true)
    expect(Object.keys(ROTULO_DO_CANAL).sort()).toEqual([...chargeChannelSchema.options].sort())
  })
})
