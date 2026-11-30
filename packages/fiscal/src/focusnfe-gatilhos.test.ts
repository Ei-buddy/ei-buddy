import { ErroDeIntegracao } from '@na-regua/contracts'
import { describe, expect, it } from 'vitest'
import { criarGatilhosFocus, criarGatilhosFocusFalso } from './focusnfe-gatilhos.js'

type Pedido = { url: string; init: RequestInit }

function fetchFalso(status: number, corpo: unknown) {
  const pedidos: Pedido[] = []
  const f = (async (url: string, init: RequestInit) => {
    pedidos.push({ url, init })
    return new Response(typeof corpo === 'string' ? corpo : JSON.stringify(corpo), { status })
  }) as unknown as typeof globalThis.fetch
  return { f, pedidos }
}

const PEDIDO = {
  token: 'token-da-empresa',
  cnpj: '12.345.678/0001-95',
  url: 'https://api.exemplo.com.br/webhooks/focus/nfsen/11111111-1111-4111-8111-111111111111',
  autorizacao: 'segredo-do-gatilho',
}

describe('gatilho da NFS-e na Focus — NR-245', () => {
  it('cadastra o evento nfsen com o token da empresa, CNPJ so com digitos e o segredo', async () => {
    const { f, pedidos } = fetchFalso(200, {
      id: 'Vj5rmkBq',
      url: PEDIDO.url,
      authorization: PEDIDO.autorizacao,
      event: 'nfsen',
      cnpj: '12345678000195',
    })
    const id = await criarGatilhosFocus({ ambiente: 'homologacao', fetch: f }).criarNfsen(PEDIDO)

    expect(id).toBe('Vj5rmkBq')
    expect(pedidos).toHaveLength(1)
    expect(pedidos[0]!.url).toBe('https://homologacao.focusnfe.com.br/v2/hooks')
    expect(pedidos[0]!.init.method).toBe('POST')
    const cabecalhos = pedidos[0]!.init.headers as Record<string, string>
    expect(cabecalhos.authorization).toBe(
      `Basic ${Buffer.from('token-da-empresa:').toString('base64')}`,
    )
    expect(JSON.parse(String(pedidos[0]!.init.body))).toEqual({
      cnpj: '12345678000195',
      event: 'nfsen',
      url: PEDIDO.url,
      authorization: 'segredo-do-gatilho',
      authorization_header: 'Authorization',
    })
  })

  it('em producao fala com o servidor de producao', async () => {
    const { f, pedidos } = fetchFalso(200, { id: 'abc' })
    await criarGatilhosFocus({ ambiente: 'producao', fetch: f }).criarNfsen(PEDIDO)
    expect(pedidos[0]!.url).toBe('https://api.focusnfe.com.br/v2/hooks')
  })

  it('recusa vira erro de integracao com a mensagem da Focus, sem o corpo', async () => {
    const { f } = fetchFalso(400, { codigo: 'requisicao_invalida', mensagem: 'URL invalida' })
    const promessa = criarGatilhosFocus({ ambiente: 'homologacao', fetch: f }).criarNfsen(PEDIDO)
    await expect(promessa).rejects.toBeInstanceOf(ErroDeIntegracao)
    await expect(promessa).rejects.toThrow('URL invalida')
    await promessa.catch((e: ErroDeIntegracao) => {
      expect(JSON.stringify(e)).not.toContain('segredo-do-gatilho')
    })
  })

  it('200 sem id tambem e falha: sem id nao ha como saber que o gatilho existe', async () => {
    const { f } = fetchFalso(200, { url: PEDIDO.url })
    await expect(
      criarGatilhosFocus({ ambiente: 'homologacao', fetch: f }).criarNfsen(PEDIDO),
    ).rejects.toBeInstanceOf(ErroDeIntegracao)
  })

  it('o falso guarda o pedido e devolve ids em sequencia', async () => {
    const g = criarGatilhosFocusFalso()
    expect(await g.criarNfsen(PEDIDO)).toBe('gatilho-1')
    expect(await g.criarNfsen(PEDIDO)).toBe('gatilho-2')
    expect(g.criados[0]).toEqual({
      cnpj: PEDIDO.cnpj,
      url: PEDIDO.url,
      autorizacao: 'segredo-do-gatilho',
    })
  })
})
