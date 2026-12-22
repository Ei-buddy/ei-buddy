import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBrasilApiCepLookup } from './cep-lookup.js'
import { createBrasilApiCnpjLookup } from './cnpj-lookup.js'
import { createBrasilApiIbgeLookup } from './ibge-lookup.js'

/**
 * As consultas a terceiros tem hora para desistir — NR-302. Um provedor que
 * aceita a conexao e nunca responde deixava a tela em "Buscando..." para sempre.
 */
describe('consultas a terceiros com limite de tempo', () => {
  afterEach(() => vi.unstubAllGlobals())

  it.each([
    ['CEP', () => createBrasilApiCepLookup().lookup('80010000')],
    ['CNPJ', () => createBrasilApiCnpjLookup().lookup('12345678000199')],
    ['municipios', () => createBrasilApiIbgeLookup().codigoIbge('PR', 'Curitiba')],
  ])('%s manda o sinal de desistir', async (_nome, consultar) => {
    const sinais: unknown[] = []
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      sinais.push(init?.signal)
      return new Response('{}', { status: 404 })
    })

    await consultar()

    expect(sinais.length).toBeGreaterThan(0)
    expect(sinais.every((s) => s instanceof AbortSignal)).toBe(true)
  })
})
