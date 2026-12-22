import { beforeEach, describe, expect, it, vi } from 'vitest'

/** O 401 do servidor encerra a sessao — NR-281. */

vi.mock('./session', () => ({ lerToken: vi.fn(), expirarSessao: vi.fn() }))

const { expirarSessao, lerToken } = await import('./session')
const { chamarApi } = await import('./api')

const responder = (status: number) =>
  vi.stubGlobal('fetch', async () => Response.json({ error: { message: 'x' } }, { status }))

describe('chamarApi com a sessao vencida', () => {
  beforeEach(() => {
    vi.mocked(expirarSessao).mockReset()
    vi.mocked(lerToken).mockResolvedValue('token-1')
  })

  it('401 numa rota com sessao encerra, com o token que foi usado', async () => {
    responder(401)
    expect(await chamarApi('/contas-a-pagar')).toMatchObject({ ok: false, status: 401 })
    expect(expirarSessao).toHaveBeenCalledWith('token-1')
  })

  it('senha errada no login nao encerra nada', async () => {
    responder(401)
    await chamarApi('/auth/login', { method: 'POST', body: {} })
    expect(expirarSessao).not.toHaveBeenCalled()
  })

  it('sem token, ou com outro erro, nao encerra', async () => {
    responder(403)
    await chamarApi('/contas-a-pagar')
    vi.mocked(lerToken).mockResolvedValue(null)
    responder(401)
    await chamarApi('/contas-a-pagar')
    expect(expirarSessao).not.toHaveBeenCalled()
  })
})
