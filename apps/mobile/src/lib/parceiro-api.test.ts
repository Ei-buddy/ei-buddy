import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Conta de Parceiro no celular — NR-279. */

vi.mock('./api', () => ({ chamarApi: vi.fn() }))

const { chamarApi } = await import('./api')
const { buscarMinhaCandidatura, reenviarCandidatura } = await import('./parceiro-api')
const { listarComissoes, registrarRepasse } = await import('./plataforma-api')

describe('conta de Parceiro', () => {
  beforeEach(() => {
    vi.mocked(chamarApi).mockReset()
    vi.mocked(chamarApi).mockResolvedValue({ ok: true, dados: {} } as never)
  })

  it('rotas da api, com o texto sem espaco sobrando', async () => {
    await buscarMinhaCandidatura()
    await reenviarCandidatura({
      pixKey: ' maria@loja.com.br ',
      pixKeyType: 'EMAIL',
      message: ' Tenho muitos clientes. ',
    })
    await listarComissoes()
    await registrarRepasse('p1', { payoutId: 'r1', amountCents: 1869 })
    expect(vi.mocked(chamarApi).mock.calls).toEqual([
      ['/parceiros/mim'],
      [
        '/parceiros/reenviar',
        {
          method: 'POST',
          body: {
            pixKey: 'maria@loja.com.br',
            pixKeyType: 'EMAIL',
            message: 'Tenho muitos clientes.',
          },
        },
      ],
      ['/admin/parceiros/comissoes', {}],
      [
        '/admin/parceiros/p1/repasses',
        { method: 'POST', body: { payoutId: 'r1', amountCents: 1869 } },
      ],
    ])
  })

  it('a recusa do servidor chega como mensagem', async () => {
    vi.mocked(chamarApi).mockResolvedValue({
      ok: false,
      message: 'Informe um CPF válido.',
    } as never)
    expect(await reenviarCandidatura({ pixKey: '1', pixKeyType: 'CPF', message: 'x' })).toEqual({
      ok: false,
      erro: 'Informe um CPF válido.',
    })
  })
})
