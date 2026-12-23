import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Fechar a venda quando ja existe outra, ou quando a resposta se perde — TRI-017, TRI-023. */

vi.mock('./api', () => ({ chamarApi: vi.fn() }))

const { chamarApi } = await import('./api')
const { fecharVenda, itensQueFaltaram, semOsVendidos } = await import('./vendas-api')

const item = (produtoId: string, quantidade: number) => ({
  produtoId,
  codigo: produtoId,
  descricao: produtoId,
  precoUnitario: 10,
  precoCusto: 5,
  quantidade,
  estoqueDisponivel: 10,
})
const pagamentos = [
  { id: 'p1', forma: 'dinheiro' as const, valor: 10, status: 'confirmado' as const },
]
const recusa = (status: number, code: string, details?: unknown) =>
  vi.mocked(chamarApi).mockResolvedValue({
    ok: false,
    status,
    code,
    message: 'mensagem da api',
    corpo: { error: { code, details } },
  })

beforeEach(() => vi.mocked(chamarApi).mockReset())

describe('fecharVenda', () => {
  it('manda o orcamento junto com a venda', async () => {
    recusa(400, 'VALIDATION_FAILED')
    await fecharVenda([item('cafe', 1)], pagamentos, 'chave', { orcamentoId: 'orc-1' })

    expect(vi.mocked(chamarApi).mock.calls[0]).toMatchObject([
      '/sales',
      { idempotencyKey: 'chave', body: { quoteId: 'orc-1' } },
    ])
  })

  it.each([
    ['sem conexao', 0, 'OFFLINE'],
    ['proxy sem resposta', 502, 'UNKNOWN'],
  ])('%s: nao afirma que a venda nao entrou', async (_caso, status, code) => {
    recusa(status, code)

    expect(await fecharVenda([item('cafe', 1)], pagamentos, 'chave')).toEqual({
      ok: false,
      semResposta: true,
      erro: expect.stringContaining('A venda pode já ter sido gravada'),
    })
  })

  it('recusa comum repassa a mensagem da api', async () => {
    recusa(400, 'VALIDATION_FAILED')
    expect(await fecharVenda([item('cafe', 1)], pagamentos, 'chave')).toEqual({
      ok: false,
      erro: 'mensagem da api',
      foiRecusada: true,
    })
  })

  it('conflito com a venda que ja existe chega inteiro na tela', async () => {
    const conflito = {
      reason: 'sale_already_registered',
      sale: { id: 'v1', number: 1, totalCents: 1000 },
      registeredItems: [{ productId: 'cafe', description: 'Cafe', quantity: 1 }],
      missingItems: [{ productId: 'pao', quantity: 2 }],
      extraItems: [],
    }
    recusa(409, 'CONFLICT', conflito)

    expect(await fecharVenda([item('cafe', 1)], pagamentos, 'chave')).toEqual({
      ok: false,
      erro: 'mensagem da api',
      conflito,
    })
  })
})

describe('o carrinho depois da recusa ou da venda', () => {
  it('fica so o que faltou, na quantidade que faltou', () => {
    expect(
      itensQueFaltaram([item('cafe', 3), item('pao', 2)], [{ productId: 'cafe', quantity: 1 }]),
    ).toEqual([item('cafe', 1)])
  })

  /* A leitura que responde durante o fechamento entra depois, e nao pode sumir
     quando o carrinho e esvaziado. */
  it('o que entrou durante o fechamento continua no carrinho', () => {
    expect(semOsVendidos([item('cafe', 2), item('pao', 1)], [item('cafe', 1)])).toEqual([
      item('cafe', 1),
      item('pao', 1),
    ])
    expect(semOsVendidos([item('cafe', 1)], [item('cafe', 1)])).toEqual([])
  })
})
