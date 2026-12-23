import { afterEach, describe, expect, it, vi } from 'vitest'
import { carregarHistorico, prontidaoFiscal, situacaoCertificado } from './vendas-api'

/** Onde a nota sai, pela tela — NR-264. */

const responde = (corpo: unknown, status = 200) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(corpo), { status })),
  )

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('prontidaoFiscal', () => {
  it.each(['homologacao', 'producao'] as const)('diz que o servidor emite em %s', async (a) => {
    responde({ environment: a, hasCertificate: true, certificateExpiresAt: '2099-12-31' })
    expect(await prontidaoFiscal()).toEqual({ certificado: 'valido', ambiente: a })
    expect(await situacaoCertificado()).toBe('valido')
  })

  it('certificado vencido ou ausente continua dizendo o ambiente', async () => {
    responde({ environment: 'producao', hasCertificate: true, certificateExpiresAt: '2000-01-01' })
    expect(await prontidaoFiscal()).toEqual({ certificado: 'expirado', ambiente: 'producao' })

    responde({ environment: 'producao', hasCertificate: false, certificateExpiresAt: null })
    expect(await prontidaoFiscal()).toEqual({ certificado: 'ausente', ambiente: 'producao' })
  })

  it('sem resposta util, nao afirma ambiente nenhum', async () => {
    responde({ error: { message: 'indisponivel' } }, 503)
    expect(await prontidaoFiscal()).toEqual({ certificado: 'ausente', ambiente: null })
  })
})

describe('historico', () => {
  const venda = (over: Record<string, unknown>) => ({
    id: 'v1',
    number: 1,
    soldAt: '2026-12-22T12:00:00.000Z',
    customerId: null,
    customerName: null,
    status: 'settled',
    grossAmountCents: 1000,
    discountCents: 0,
    netAmountCents: 1000,
    taxAmountCents: 0,
    cardFeeAmountCents: 0,
    refundedAmountCents: 0,
    items: [],
    payments: [],
    invoiceNumber: 12,
    invoiceAccessKey: '4'.repeat(44),
    ...over,
  })

  it('a nota leva o ambiente em que saiu; sem nota, nenhum', async () => {
    responde({
      sales: [
        venda({ invoiceEnvironment: 'homologacao' }),
        venda({ id: 'v2', invoiceNumber: null, invoiceAccessKey: null, invoiceEnvironment: null }),
      ],
      total: 2,
      summary: { salesCount: 2, grossCents: 2000, netAfterFeesCents: 2000 },
    })

    const r = await carregarHistorico({ termo: '', de: '', ate: '', pagina: 1, porPagina: 20 })
    expect(r.ok && r.dados.vendas.map((v) => v.notaAmbiente)).toEqual(['homologacao', null])
  })
})
