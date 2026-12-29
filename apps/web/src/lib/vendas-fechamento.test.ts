import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buscarPorEan,
  criarVenda,
  itensQueFaltaram,
  juntarItens,
  type ItemCarrinho,
} from './vendas-api'

/** O carrinho e o fechamento quando a resposta demora ou se perde — TRI-016, TRI-017, TRI-023. */

const item = (produtoId: string, quantidade: number, precoUnitario = 10): ItemCarrinho => ({
  produtoId,
  codigo: produtoId,
  descricao: produtoId,
  precoUnitario,
  precoCusto: 5,
  quantidade,
  estoqueDisponivel: 10,
})

const dados = {
  clienteId: null,
  clienteNome: 'Venda sem cliente',
  itens: [item('cafe', 1)],
  desconto: null,
  pagamentos: [{ id: 'p1', forma: 'dinheiro' as const, valor: 10, status: 'confirmado' as const }],
}

function responder(status: number, corpo: string) {
  const pedido = vi.fn(async (_url: string, _init?: RequestInit) => new Response(corpo, { status }))
  vi.stubGlobal('fetch', pedido)
  return pedido
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('juntarItens', () => {
  it('soma a quantidade do produto repetido, em qualquer ordem', () => {
    const leituras = [item('cafe', 1), item('pao', 1), item('cafe', 1)]

    expect(
      leituras.reduce((atual, lido) => juntarItens(atual, [lido]), [] as ItemCarrinho[]),
    ).toEqual([item('cafe', 2), item('pao', 1)])
  })

  it('o preco que ja estava no carrinho vale: e o prometido no orcamento', () => {
    expect(juntarItens([item('cafe', 2, 8)], [item('cafe', 1, 10)])).toEqual([item('cafe', 3, 8)])
  })
})

it('itensQueFaltaram deixa so o que ficou fora da venda, na quantidade que faltou', () => {
  expect(
    itensQueFaltaram([item('cafe', 3), item('pao', 2)], [{ productId: 'cafe', quantity: 1 }]),
  ).toEqual([item('cafe', 1)])
})

describe('buscarPorEan — TRI-022', () => {
  it('acha o produto da loja', async () => {
    responder(200, JSON.stringify({ id: 'p1', description: 'Café', stock: 3, salePriceCents: 990 }))

    expect(await buscarPorEan('789')).toMatchObject({
      situacao: 'encontrado',
      produto: { id: 'p1', descricao: 'Café', precoVenda: 9.9, estoque: 3 },
    })
  })

  it('so o 404 quer dizer que o codigo nao esta no catalogo', async () => {
    responder(404, JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Não achei.' } }))
    expect(await buscarPorEan('789')).toEqual({ situacao: 'fora-do-catalogo' })
  })

  it('sessao vencida e servidor fora dizem o motivo', async () => {
    responder(401, JSON.stringify({ error: { message: 'Entre na sua conta para continuar.' } }))
    expect(await buscarPorEan('789')).toEqual({
      situacao: 'falhou',
      erro: 'Entre na sua conta para continuar.',
    })

    responder(503, 'gateway fora')
    expect(await buscarPorEan('789')).toMatchObject({ situacao: 'falhou' })
  })

  it('sem rede fala da conexao', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('offline')))
    expect(await buscarPorEan('789')).toEqual({
      situacao: 'falhou',
      erro: 'Sem conexão. Verifique sua internet.',
    })
  })
})

describe('criarVenda', () => {
  it('vendeu sem saldo: o aviso sai em portugues, e nao "[object Object]"', async () => {
    const stockWarnings = [
      { productId: 'p1', description: 'Café 500g', requested: 2, available: 1 },
    ]
    responder(201, JSON.stringify({ sale: { id: 'v1', number: 1 }, stockWarnings }))

    expect(await criarVenda(dados, 'chave')).toMatchObject({
      ok: true,
      avisoDeEstoque: expect.stringContaining('Café 500g (vendeu 2, havia 1)'),
    })
  })

  it('manda o orcamento junto com a venda', async () => {
    const pedido = responder(201, JSON.stringify({ sale: { id: 'v1', number: 1 } }))

    await criarVenda({ ...dados, orcamentoId: 'orc-1' }, 'chave')

    expect(JSON.parse(String(pedido.mock.calls[0]![1]!.body))).toMatchObject({ quoteId: 'orc-1' })
  })

  it('sem conexao: nao afirma que a venda nao entrou', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))

    expect(await criarVenda(dados, 'chave')).toEqual({
      ok: false,
      foiRecusada: false,
      semResposta: true,
      error:
        'Sem conexão. A venda pode já ter sido gravada. ' +
        'Toque em "Fechar venda" de novo: ela não entra duas vezes.',
    })
  })

  it.each([
    ['o site nao ouviu a api a tempo', 503, '{"error":{"code":"UNAVAILABLE","message":"x"}}'],
    ['pagina de erro do proxy', 502, '<html>'],
    ['sucesso cortado no meio', 201, '{"sale":'],
  ])('%s: tambem e duvida', async (_caso, status, corpo) => {
    responder(status, corpo)

    expect(await criarVenda(dados, 'chave')).toMatchObject({
      ok: false,
      semResposta: true,
      error: expect.stringContaining('A venda pode já ter sido gravada'),
    })
  })

  it.each([
    [400, 'VALIDATION_FAILED', true],
    [500, 'INTERNAL', false],
  ])('recusa da api (%s) repassa a mensagem dela', async (status, code, foiRecusada) => {
    responder(status, JSON.stringify({ error: { code, message: 'mensagem da api' } }))

    expect(await criarVenda(dados, 'chave')).toEqual({
      ok: false,
      foiRecusada,
      error: 'mensagem da api',
    })
  })

  it('conflito com a venda que ja existe chega inteiro na tela', async () => {
    const conflito = { reason: 'quote_already_sold', sale: { id: 'v1', number: 7 } }
    responder(
      409,
      JSON.stringify({
        error: { code: 'CONFLICT', message: 'mensagem da api', details: conflito },
      }),
    )

    expect(await criarVenda(dados, 'chave')).toEqual({
      ok: false,
      foiRecusada: false,
      error: 'mensagem da api',
      conflito,
    })
  })
})
