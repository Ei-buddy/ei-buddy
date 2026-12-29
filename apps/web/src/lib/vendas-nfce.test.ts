import { afterEach, describe, expect, it, vi } from 'vitest'
import { describeNfce, emitirNfce } from './vendas-api'

/** Pedir a NFC-e e acompanhar ate a SEFAZ responder — NR-265. */

const AUTORIZADA = {
  status: 'authorized',
  accessKey: '4'.repeat(44),
  number: 12,
  danfeUrl: 'https://focus.invalid/1.html',
  environment: 'producao',
}

/** O `POST` responde com `pedido`; cada `GET` seguinte, com o proximo estado. */
function servidor(estados: unknown[], pedido = { status: 202, corpo: {} as unknown }) {
  const metodos: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      metodos.push(init?.method ?? 'GET')
      if (init?.method === 'POST') {
        return new Response(JSON.stringify(pedido.corpo), { status: pedido.status })
      }
      return new Response(JSON.stringify(estados.length > 1 ? estados.shift() : estados[0]))
    }),
  )
  return metodos
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('emitirNfce', () => {
  it('espera a fila e devolve a nota com o ambiente em que saiu', async () => {
    const metodos = servidor([{ status: 'pending' }, { status: 'pending' }, AUTORIZADA])
    expect(await emitirNfce('v1', 0)).toEqual({
      ok: true,
      nota: {
        numero: 12,
        chave: AUTORIZADA.accessKey,
        url: AUTORIZADA.danfeUrl,
        ambiente: 'producao',
        isInContingency: false,
      },
    })
    expect(metodos).toEqual(['POST', 'GET', 'GET', 'GET'])
  })

  it('contingencia tambem e nota, sem PDF ainda', async () => {
    servidor([{ status: 'contingency', accessKey: 'c', number: 3, reason: 'SEFAZ fora' }])
    const r = await emitirNfce('v1', 0)
    expect(r.ok && r.nota).toMatchObject({
      numero: 3,
      url: '',
      ambiente: null,
      isInContingency: true,
    })
  })

  it('recusa da SEFAZ devolve o motivo dela', async () => {
    servidor([{ status: 'rejected', rejection: { code: '462', message: 'CSC invalido.' } }])
    expect(await emitirNfce('v1', 0)).toEqual({ ok: false, error: 'CSC invalido.' })
  })

  it('pedido recusado nem consulta: a mensagem do servidor ja diz o que fazer', async () => {
    const metodos = servidor([], {
      status: 409,
      corpo: { error: { message: 'Falta o certificado digital.' } },
    })
    expect(await emitirNfce('v1', 0)).toEqual({
      ok: false,
      error: 'Falta o certificado digital.',
    })
    expect(metodos).toEqual(['POST'])
  })

  it('fila lenta: desiste dizendo que ainda processa, e nao que falhou', async () => {
    const metodos = servidor([{ status: 'pending' }])
    const r = await emitirNfce('v1', 0)
    expect(!r.ok && r.error).toMatch(/ainda está sendo processada/)
    expect(metodos).toHaveLength(13)
  })
})

describe('describeNfce — TRI-024', () => {
  const PROCESSING = { status: 'processing', requestedAt: '2026-12-22T12:00:00.000Z' } as const

  /* O defeito: a pedida aparecia como "Nenhuma", e era pedida de novo ou esquecida. */
  it.each([
    ['a caminho', { ...PROCESSING, isWithdrawn: false }, false, 'Tentar agora'],
    ['parada pelo estorno', { ...PROCESSING, isWithdrawn: true }, false, 'Continuar a emissão'],
    ['de venda estornada', { ...PROCESSING, isWithdrawn: true }, true, null],
  ] as const)('a nota pedida %s nunca e "nenhuma"', (_caso, state, isSaleReversed, action) => {
    const view = describeNfce(state, isSaleReversed)
    expect(view).toMatchObject({ badge: { label: 'NFC-e em processamento' }, action })
    expect(view.text).toMatch(/^Pedida em \d{2}\/\d{2}\/\d{4} \d{2}:\d{2}\./)
    expect(view.text).not.toMatch(/Nenhuma/)
  })

  it('consulta que falhou nao afirma que nao ha nota', () => {
    expect(describeNfce(null, false).text).toMatch(/Não foi possível consultar/)
  })

  it('a recusa mostra o motivo e deixa tentar de novo', () => {
    const rejection = { code: '725', message: 'CFOP inválido.' }
    expect(describeNfce({ status: 'rejected', rejection }, false)).toEqual({
      badge: { tone: 'danger', label: 'NFC-e recusada' },
      text: 'CFOP inválido.',
      action: 'Tentar de novo',
    })
  })

  it('a cancelada nao oferece uma segunda nota', () => {
    expect(describeNfce({ status: 'cancelled' }, false)).toMatchObject({
      hasXml: true,
      text: 'NFC-e cancelada.',
      action: null,
    })
  })

  it.each([null, { status: 'pending' }, { status: 'cancelled' }] as const)(
    'venda estornada nao oferece emitir: %j',
    (state) => expect(describeNfce(state, true).action).toBeNull(),
  )
})
