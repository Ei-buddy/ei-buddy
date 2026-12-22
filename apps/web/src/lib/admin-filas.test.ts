import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOTE_DE_PEDIDOS, resolverPedidos, resumoDaAcao } from './admin-api'

afterEach(() => vi.unstubAllGlobals())

describe('filas da plataforma — RNF-062', () => {
  it('manda so a fila e o id, e nunca mais do que a api aceita', async () => {
    const fetch = vi.fn(async () => new Response('{"done":100,"missing":0}', { status: 200 }))
    vi.stubGlobal('fetch', fetch)
    const pedidos = Array.from({ length: LOTE_DE_PEDIDOS + 20 }, (_, i) => ({
      queue: 'invoice-issue',
      id: `n${i}`,
      reason: 'Focus fora do ar',
    }))

    await resolverPedidos('retry', pedidos)

    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    const corpo = JSON.parse(String(init.body))
    expect(url).toBe('/api/admin/filas')
    expect(corpo.action).toBe('retry')
    expect(corpo.jobs).toHaveLength(LOTE_DE_PEDIDOS)
    /* O contrato e estrito: campo a mais viraria 400. */
    expect(corpo.jobs[0]).toEqual({ queue: 'invoice-issue', id: 'n0' })
  })

  it.each([
    ['retry', { done: 1, missing: 0 }, '1 pedido voltou para a fila.'],
    ['retry', { done: 3, missing: 1 }, '3 pedidos voltaram para a fila. 1 já não estava na lista.'],
    ['discard', { done: 1, missing: 0 }, '1 pedido descartado.'],
    ['discard', { done: 0, missing: 2 }, '0 pedidos descartados. 2 já não estavam na lista.'],
  ] as const)('%s %o', (acao, r, texto) => expect(resumoDaAcao(acao, r)).toBe(texto))
})
