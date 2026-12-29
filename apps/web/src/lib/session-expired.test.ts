import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bffFetch } from './bff-fetch'
import { pedir } from './http'
import { onSessionExpired } from './session-expired'

/** O 401 de qualquer tela pergunta a sessao, e so ela decide que venceu — TRI-014. */

const answer = (status: number) => new Response('{}', { status })

describe('sessao vencida', () => {
  const expired = vi.fn()
  let stop: () => void
  let sessionStatus: number

  const server = vi.fn(async (path: string) =>
    path === '/api/session' ? answer(sessionStatus) : answer(path === '/api/ok' ? 200 : 401),
  )
  const sessionChecks = () => server.mock.calls.filter(([path]) => path === '/api/session').length
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

  beforeEach(() => {
    sessionStatus = 401
    vi.stubGlobal('fetch', server)
    stop = onSessionExpired(expired)
  })

  afterEach(async () => {
    await settle()
    stop()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('avisa uma vez quando varias chamadas falham juntas', async () => {
    const [a, b, c] = await Promise.all([bffFetch('/api/a'), bffFetch('/api/b'), pedir('/api/c')])
    await settle()

    expect(sessionChecks()).toBe(1)
    expect(expired).toHaveBeenCalledTimes(1)
    /* Quem chamou recebe a resposta como veio. */
    expect([a.status, b.status]).toEqual([401, 401])
    expect(c).toMatchObject({ ok: false, status: 401 })
  })

  it('a sessao valida que levou 401, como o Super Admin sem loja, nao e avisada', async () => {
    sessionStatus = 200
    await bffFetch('/api/a')
    await settle()

    expect(sessionChecks()).toBe(1)
    expect(expired).not.toHaveBeenCalled()
  })

  it('volta a avisar na proxima vez', async () => {
    await bffFetch('/api/a')
    await settle()
    await bffFetch('/api/a')
    await settle()
    expect(expired).toHaveBeenCalledTimes(2)
  })

  it('sem internet na pergunta, nao afirma nada', async () => {
    server.mockImplementationOnce(async () => answer(401))
    server.mockImplementationOnce(async () => Promise.reject(new TypeError('offline')))
    await bffFetch('/api/a')
    await settle()
    expect(expired).not.toHaveBeenCalled()
  })

  it('resposta boa, ou tela sem ninguem ouvindo, nao pergunta nada', async () => {
    await bffFetch('/api/ok')
    stop()
    await bffFetch('/api/a')
    await settle()
    expect(sessionChecks()).toBe(0)
  })
})
