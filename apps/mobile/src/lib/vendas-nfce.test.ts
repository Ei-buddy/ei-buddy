import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Pedir a NFC-e e acompanhar ate a SEFAZ responder — NR-265, como no web. */

const metodos: string[] = []
let pedido: unknown
let estados: unknown[] = []

vi.mock('./api', () => ({
  chamarApi: vi.fn((_caminho: string, opcoes?: { method?: string }) => {
    metodos.push(opcoes?.method ?? 'GET')
    if (opcoes?.method === 'POST') return Promise.resolve(pedido)
    const dados = estados.length > 1 ? estados.shift() : estados[0]
    return Promise.resolve({ ok: true, dados })
  }),
}))

const { emitirNfce } = await import('./vendas-api.js')

const AUTORIZADA = {
  status: 'authorized',
  accessKey: '4'.repeat(44),
  number: 12,
  danfeUrl: 'https://focus.invalid/1.html',
  environment: 'producao',
}

beforeEach(() => {
  metodos.length = 0
  pedido = { ok: true, dados: {} }
  estados = []
})

describe('emitirNfce', () => {
  it('espera a fila e devolve a nota com o ambiente em que saiu', async () => {
    estados = [{ status: 'pending' }, AUTORIZADA]
    expect(await emitirNfce('v1', 0)).toEqual({
      ok: true,
      nota: {
        numero: 12,
        chave: AUTORIZADA.accessKey,
        url: AUTORIZADA.danfeUrl,
        ambiente: 'producao',
      },
    })
    expect(metodos).toEqual(['POST', 'GET', 'GET'])
  })

  it('recusa da SEFAZ devolve o motivo dela', async () => {
    estados = [{ status: 'rejected', rejection: { code: '462', message: 'CSC invalido.' } }]
    expect(await emitirNfce('v1', 0)).toEqual({ ok: false, erro: 'CSC invalido.' })
  })

  it('pedido recusado nem consulta', async () => {
    pedido = { ok: false, status: 409, code: 'CONFLICT', message: 'Falta o certificado digital.' }
    expect(await emitirNfce('v1', 0)).toEqual({ ok: false, erro: 'Falta o certificado digital.' })
    expect(metodos).toEqual(['POST'])
  })

  it('fila lenta: desiste dizendo que ainda processa, e nao que falhou', async () => {
    estados = [{ status: 'pending' }]
    const r = await emitirNfce('v1', 0)
    expect(!r.ok && r.erro).toMatch(/ainda está sendo processada/)
  })
})
