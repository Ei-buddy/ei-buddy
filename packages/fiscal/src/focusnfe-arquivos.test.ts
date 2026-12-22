import { describe, expect, it } from 'vitest'
import { criarBaixadorDeXmlFocus } from './focusnfe-arquivos.js'

/** Baixar o XML da nota na Focus — RNF-037, NR-267. */

function baixador(responder: () => Response | Promise<Response>, token: string | undefined = 'tk') {
  const pedidos: { url: string; authorization: string | null }[] = []
  const fetch: typeof globalThis.fetch = async (entrada, init) => {
    pedidos.push({
      url: String(entrada),
      authorization: new Headers(init?.headers).get('authorization'),
    })
    return responder()
  }
  return {
    pedidos,
    baixador: criarBaixadorDeXmlFocus({
      ambiente: 'homologacao',
      credenciais: { tokenDe: async () => token },
      fetch,
    }),
  }
}

describe('criarBaixadorDeXmlFocus', () => {
  it('baixa do servidor em que a nota saiu, com o token da loja', async () => {
    const b = baixador(() => new Response('<nfe/>'))
    expect(await b.baixador.download('e1', '/arquivos/1.xml')).toBe('<nfe/>')
    expect(b.pedidos).toEqual([
      {
        url: 'https://homologacao.focusnfe.com.br/arquivos/1.xml',
        authorization: `Basic ${Buffer.from('tk:').toString('base64')}`,
      },
    ])
  })

  it.each([
    '//outro.exemplo/x.xml',
    'https://outro.exemplo/x.xml',
    'http://homologacao.focusnfe.com.br/x',
  ])('nao manda o token para fora da Focus: %s', async (path) => {
    const b = baixador(() => new Response('<nfe/>'))
    await expect(b.baixador.download('e1', path)).rejects.toThrow(/fora da Focus/)
    expect(b.pedidos).toEqual([])
  })

  it('404 e "ainda nao ha arquivo", e nao erro', async () => {
    const b = baixador(() => new Response('', { status: 404 }))
    expect(await b.baixador.download('e1', '/arquivos/1.xml')).toBeUndefined()
  })

  it.each([401, 403, 429, 500, 503])('%i lanca: o arquivo continua pendente', async (status) => {
    const b = baixador(() => new Response('<erro/>', { status }))
    await expect(b.baixador.download('e1', '/arquivos/1.xml')).rejects.toThrow(String(status))
  })

  it('rede caida e loja sem token lancam, sem pedido no segundo caso', async () => {
    const rede = baixador(() => Promise.reject(new TypeError('fetch failed')))
    await expect(rede.baixador.download('e1', '/a.xml')).rejects.toThrow(/nao respondeu/)

    const semToken = criarBaixadorDeXmlFocus({
      ambiente: 'producao',
      credenciais: { tokenDe: async () => undefined },
      fetch: async () => {
        throw new Error('nao devia chamar')
      },
    })
    await expect(semToken.download('e1', '/a.xml')).rejects.toThrow(/sem token/)
  })
})
