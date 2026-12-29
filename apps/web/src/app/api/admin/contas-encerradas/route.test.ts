import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** O caminho da tela "Contas encerradas" ate a api, e quem fica de fora — NR-416. */

const session = vi.hoisted(() => ({ token: undefined as string | undefined }))
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: () => (session.token === undefined ? undefined : { value: session.token }),
  }),
}))

const FORBIDDEN = {
  error: { code: 'FORBIDDEN', message: 'Somente Super Admin cuida das contas encerradas.' },
}

let received: string[]

/** Uma api de mentira que so atende o token do Super Admin, como a de verdade. */
beforeEach(() => {
  received = []
  session.token = undefined
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    received.push(`${init.method ?? 'GET'} ${new URL(url).pathname}`)
    return new Headers(init.headers).get('authorization') === 'Bearer super-admin'
      ? Response.json({ companyId: 'loja' })
      : Response.json(FORBIDDEN, { status: 403 })
  })
})

afterEach(() => vi.unstubAllGlobals())

async function callAll(id: string): Promise<Response[]> {
  const { GET } = await import('./route')
  const { DELETE } = await import('../empresas/[id]/eventos-de-uso/route')
  const { POST } = await import('../empresas/[id]/eventos-de-uso/conferencia/route')
  const request = new Request('https://exemplo.test')
  const context = { params: Promise.resolve({ id }) }
  return [await GET(), await DELETE(request, context), await POST(request, context)]
}

const statuses = (responses: Response[]) => responses.map((r) => r.status)

describe('/api/admin/contas-encerradas', () => {
  it('sem sessao: 401, e a api nem e chamada', async () => {
    expect(statuses(await callAll('loja'))).toEqual([401, 401, 401])
    expect(received).toEqual([])
  })

  it('a dona da loja recebe o 403 da api, com a mensagem', async () => {
    session.token = 'dona'
    const responses = await callAll('loja')
    expect(statuses(responses)).toEqual([403, 403, 403])
    expect(await responses[1]!.json()).toEqual(FORBIDDEN)
  })

  it('o Super Admin chega a loja pedida, e o id nao escapa do caminho', async () => {
    session.token = 'super-admin'
    expect(statuses(await callAll('../usuarios'))).toEqual([200, 200, 200])
    expect(received).toEqual([
      'GET /admin/contas-encerradas',
      'DELETE /admin/empresas/..%2Fusuarios/eventos-de-uso',
      'POST /admin/empresas/..%2Fusuarios/eventos-de-uso/conferencia',
    ])
  })
})
