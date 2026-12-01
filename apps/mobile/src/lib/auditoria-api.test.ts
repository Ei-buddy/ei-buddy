import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Auditoria no celular: a da loja (US-061) e a da plataforma (NR-251,
 * DEC-033) vao para rotas diferentes — as mesmas do web.
 */

vi.mock('./api', () => ({ chamarApi: vi.fn() }))

const { chamarApi } = await import('./api')
const { listarPessoasDaPlataforma, listarPessoasDaTrilha, listarTrilha, listarTrilhaDaPlataforma } =
  await import('./auditoria-api')

describe('auditoria', () => {
  beforeEach(() => {
    vi.mocked(chamarApi).mockReset()
    vi.mocked(chamarApi).mockResolvedValue({
      ok: true,
      dados: { actors: [], entries: [], total: 0 },
    } as never)
  })

  it('loja e plataforma em rotas separadas', async () => {
    await listarPessoasDaTrilha()
    await listarPessoasDaPlataforma()
    await listarTrilha({ actorId: 'p1', page: 1 })
    await listarTrilhaDaPlataforma({ actorId: 'p1', page: 2 })
    expect(vi.mocked(chamarApi).mock.calls.map((c) => c[0])).toEqual([
      '/auditoria/pessoas',
      '/admin/auditoria/pessoas',
      '/auditoria?actorId=p1&page=1&pageSize=30',
      '/admin/auditoria?actorId=p1&page=2&pageSize=30',
    ])
  })

  it('recusa da api vira a mensagem dela', async () => {
    vi.mocked(chamarApi).mockResolvedValueOnce({
      ok: false,
      message: 'Somente Super Admin vê a auditoria da plataforma.',
    } as never)
    expect(await listarPessoasDaPlataforma()).toEqual({
      ok: false,
      erro: 'Somente Super Admin vê a auditoria da plataforma.',
    })
  })
})
