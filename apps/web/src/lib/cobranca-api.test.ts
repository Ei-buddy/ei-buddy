import {
  chargeChannelSchema,
  nomeDoRecebivel as doContrato,
  PREFIXO_RECEBIVEL_DE_CARTAO,
} from '@na-regua/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  cobradoHoje,
  daParaCobrar,
  descreverUltimaCobranca,
  PREFIXO_DE_CARTAO,
  prepararCobranca,
  registrarCobranca,
  nomeDoRecebivel,
  ROTULO_DO_CANAL,
} from './cobranca-api'

const AGORA = new Date(2026, 11, 22, 20, 0)
const em = (dia: number, hora = 14, minuto = 5) =>
  new Date(2026, 11, dia, hora, minuto).toISOString()

afterEach(() => vi.unstubAllGlobals())

describe('copias do contrato', () => {
  it('nao se separam dele', () => {
    expect(PREFIXO_DE_CARTAO).toBe(PREFIXO_RECEBIVEL_DE_CARTAO)
    for (const d of [
      'Cartao de credito 1/3',
      'Cartao de debito',
      'Fiado',
      'Recebimento em cash',
      'Recebimento em pix',
      'Recebimento em dinheiro',
      'Conserto do Cartao de credito',
    ]) {
      expect(nomeDoRecebivel(d)).toBe(doContrato(d))
    }
    expect(nomeDoRecebivel('Cartao de credito 1/3')).toBe('Cartão de crédito 1/3')
    expect(Object.keys(ROTULO_DO_CANAL).sort()).toEqual([...chargeChannelSchema.options].sort())
  })
})

describe('daParaCobrar', () => {
  const titulo = { customerId: 'c1', description: 'Fiado', status: 'open' }
  it.each([
    [titulo, true],
    [{ ...titulo, status: 'partially_settled' }, true],
    [{ ...titulo, status: 'settled' }, false],
    /* Venda sem identificar o cliente: nao ha a quem mandar. */
    [{ ...titulo, customerId: null }, false],
    /* Quem deve a parcela do cartao e a operadora. */
    [{ ...titulo, description: 'Cartao de credito 1/3' }, false],
  ])('%o → %s', (t, esperado) => expect(daParaCobrar(t)).toBe(esperado))
})

describe('descreverUltimaCobranca — RF-069', () => {
  it.each([
    [em(22), 'Cobrado hoje às 14:05 pelo WhatsApp da loja'],
    [em(21, 23, 59), 'Cobrado ontem às 23:59 pelo WhatsApp da loja'],
    [em(5), 'Cobrado em 05/12/2026 pelo WhatsApp da loja'],
  ])('%s', (lastChargedAt, texto) => {
    expect(
      descreverUltimaCobranca({ lastChargedAt, lastChargeChannel: 'whatsapp_loja' }, AGORA),
    ).toBe(texto)
  })

  it('nunca cobrado nao diz nada, e o assistente aparece como assistente', () => {
    expect(descreverUltimaCobranca({ lastChargedAt: null, lastChargeChannel: null })).toBeNull()
    expect(
      descreverUltimaCobranca(
        { lastChargedAt: em(22), lastChargeChannel: 'whatsapp_eibuddy' },
        AGORA,
      ),
    ).toContain('assistente do EiBuddy')
  })

  it('cobradoHoje olha o dia, e nao as ultimas 24 horas', () => {
    expect(cobradoHoje(em(22, 0, 1), AGORA)).toBe(true)
    expect(cobradoHoje(em(21, 23, 59), AGORA)).toBe(false)
    expect(cobradoHoje(null, AGORA)).toBe(false)
  })
})

describe('os pedidos', () => {
  it('um titulo vai na busca; tudo do cliente vai sem ela; o registro sobrevive a pagina', async () => {
    const fetch = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetch)

    await prepararCobranca('c1', 't1')
    await prepararCobranca('c1')
    await registrarCobranca('c1', ['t1'])

    const chamadas = fetch.mock.calls as unknown as [string, RequestInit][]
    expect(chamadas.map(([url]) => url)).toEqual([
      '/api/clientes/c1/cobranca?titulo=t1',
      '/api/clientes/c1/cobranca',
      '/api/clientes/c1/cobrancas',
    ])
    expect(chamadas[2]![1]).toMatchObject({
      method: 'POST',
      keepalive: true,
      body: '{"receivableIds":["t1"]}',
    })
  })
})
