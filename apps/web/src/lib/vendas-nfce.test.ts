import { afterEach, describe, expect, it, vi } from 'vitest'
import { emitirNfce } from './vendas-api'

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
      },
    })
    expect(metodos).toEqual(['POST', 'GET', 'GET', 'GET'])
  })

  it('contingencia tambem e nota, sem PDF ainda', async () => {
    servidor([{ status: 'contingency', accessKey: 'c', number: 3, reason: 'SEFAZ fora' }])
    const r = await emitirNfce('v1', 0)
    expect(r.ok && r.nota).toMatchObject({ numero: 3, url: '', ambiente: null })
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
