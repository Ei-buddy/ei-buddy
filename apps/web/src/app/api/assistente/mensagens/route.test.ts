import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CONTEXTO_VAZIO,
  enviarMensagem,
  FALHA_DO_AGENTE,
  responderProposta,
  RESPOSTA_SIM,
} from '@/lib/assistente-api'
import { POST } from './route'

/**
 * Da tela ate a api, passando pelo BFF de verdade — TRI-056.
 *
 * So a rede e falsa: o `fetch` da tela cai na rota, e o da rota cai em `api`. O
 * servidor continua depois que a tela desiste, entao "nao tive resposta" nunca
 * pode virar "nao sei fazer isso": quem refaz o pedido vende duas vezes.
 */

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => ({ value: 'sessao-de-teste' }) }),
}))

const PAGE = '/api/assistente/mensagens'
const apiError = (status: number, code: string, message = 'Mensagem da api.') =>
  Response.json({ error: { code, message } }, { status })

let api: () => Promise<Response>
/** O que ha entre a tela e o site: um proxy pode responder no lugar dele. */
let proxy: (() => Promise<Response>) | undefined

beforeEach(() => {
  proxy = undefined
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url !== PAGE) return api()
    if (proxy !== undefined) return proxy()
    return POST(new NextRequest(`https://exemplo.test${PAGE}`, init as { method: string }))
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const type = () =>
  enviarMensagem({ texto: 'vende 2 cafés no pix', propostaNaTela: null }, CONTEXTO_VAZIO)
const touchYes = () =>
  responderProposta({ texto: RESPOSTA_SIM, confirmationId: 'c-1' }, CONTEXTO_VAZIO)

const html = (status: number) => async () => new Response('<html>erro</html>', { status })

describe('sem resposta do assistente', () => {
  it.each<[string, { api?: typeof api; proxy?: typeof api }]>([
    [
      'o prazo do site acabou',
      { api: () => Promise.reject(new DOMException('demorou', 'TimeoutError')) },
    ],
    ['a api esta fora do ar', { api: () => Promise.reject(new TypeError('fetch failed')) }],
    ['a api quebrou no meio', { api: async () => apiError(500, 'INTERNAL') }],
    ['502 de um proxy ate a api', { api: html(502) }],
    ['503 de um proxy ate a api', { api: html(503) }],
    ['504 de um proxy ate a api', { api: html(504) }],
    ['503 de um proxy na frente do site', { proxy: html(503) }],
    ['504 de um proxy na frente do site', { proxy: html(504) }],
    ['a conexao da pessoa caiu', { proxy: () => Promise.reject(new TypeError('Failed to fetch')) }],
    ['a resposta se cortou no caminho', { proxy: async () => new Response('{"kind":"ans') }],
  ])('%s: diz que nao sabe se chegou, e como repetir sem gravar duas vezes', async (_, network) => {
    api = network.api ?? (async () => apiError(500, 'INTERNAL'))
    proxy = network.proxy

    const touched = await touchYes()
    expect(touched.intencao).toBe(FALHA_DO_AGENTE)
    expect(touched.texto).toMatch(/Não sei se a sua resposta chegou\. Toque de novo na proposta/)

    const typed = await type()
    expect(typed.intencao).toBe(FALHA_DO_AGENTE)
    expect(typed.texto).toMatch(/Não sei se a sua mensagem chegou\. Mande a mesma mensagem/)

    for (const { texto } of [touched, typed]) {
      expect(texto).not.toMatch(/não sei responder|tente de novo em instantes|api|http/i)
    }
  })
})

describe('a api respondeu', () => {
  it('sem modelo na instalacao: responde por palavra-chave', async () => {
    api = async () => apiError(503, 'AGENT_NOT_CONFIGURED')
    const r = await enviarMensagem({ texto: 'asdfgh', propostaNaTela: null }, CONTEXTO_VAZIO)
    expect(r.intencao).toBe('desconhecida')
  })

  it('recusa: mostra o motivo dela, sem duvida se chegou', async () => {
    api = async () => apiError(429, 'RATE_LIMITED', 'Espere um minuto.')
    expect((await type()).texto).toBe('Espere um minuto.')
    expect(await touchYes()).toMatchObject({
      texto: 'Espere um minuto.',
      intencao: FALHA_DO_AGENTE,
    })
  })
})
