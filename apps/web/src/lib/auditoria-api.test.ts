import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  listarPessoasDaPlataforma,
  listarPessoasDaTrilha,
  listarTrilha,
  listarTrilhaDaPlataforma,
} from './auditoria-api'

/**
 * Auditoria: a da loja (US-061) e a da plataforma (NR-251, DEC-033) vao para
 * rotas diferentes do BFF — trocar uma pela outra mostraria a um dono a trilha
 * da plataforma (a api recusaria) ou ao Super Admin so a da loja ativa.
 */
describe('chamadas ao BFF da auditoria', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('loja e plataforma em rotas separadas, com os mesmos filtros e sem os vazios', async () => {
    const fetch = vi.fn<(url: string) => Promise<Response>>(async () => Response.json({}))
    vi.stubGlobal('fetch', fetch)

    await listarPessoasDaTrilha()
    await listarPessoasDaPlataforma()
    await listarTrilha({ actorId: 'p-1', entity: '', page: 1, pageSize: 50 })
    await listarTrilhaDaPlataforma({
      actorId: 'p-1',
      action: 'updated',
      from: '2026-12-01T03:00:00.000Z',
      page: 2,
      pageSize: 50,
    })

    expect(fetch.mock.calls.map((c) => c[0])).toEqual([
      '/api/auditoria/pessoas',
      '/api/admin/auditoria/pessoas',
      '/api/auditoria?actorId=p-1&page=1&pageSize=50',
      '/api/admin/auditoria?actorId=p-1&action=updated&from=2026-12-01T03%3A00%3A00.000Z&page=2&pageSize=50',
    ])
  })
})
