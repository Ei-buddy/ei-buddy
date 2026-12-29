import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** O caminho da tela "Metricas" ate a api, e quem fica de fora — NR-411. */

const session = vi.hoisted(() => ({ token: undefined as string | undefined }))
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: () => (session.token === undefined ? undefined : { value: session.token }),
  }),
}))

const FORBIDDEN = {
  error: { code: 'FORBIDDEN', message: 'Somente Super Admin vê as métricas da plataforma.' },
}

type Received = { url: string; method: string; token: string | null; body: unknown }
let received: Received[]

/** Uma api de mentira que so atende o token do Super Admin, como a de verdade. */
beforeEach(() => {
  received = []
  session.token = undefined
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const token = new Headers(init.headers).get('authorization')
    const body = init.body == null ? undefined : JSON.parse(String(init.body))
    received.push({
      url: new URL(url).pathname + new URL(url).search,
      method: init.method ?? 'GET',
      token,
      body,
    })
    if (token !== 'Bearer super-admin') return Response.json(FORBIDDEN, { status: 403 })
    return init.method === 'PUT'
      ? new Response(null, { status: 204 })
      : Response.json({ metrics: [] })
  })
})

afterEach(() => vi.unstubAllGlobals())

const read = async (search: string) => {
  const { GET } = await import('./route')
  return GET(new NextRequest(`https://exemplo.test/api/admin/metricas${search}`))
}

const mark = async (id: string, isTest: boolean) => {
  const { PUT } = await import('../empresas/[id]/teste/route')
  return PUT(
    new Request('https://exemplo.test', { method: 'PUT', body: JSON.stringify({ isTest }) }),
    { params: Promise.resolve({ id }) },
  )
}

describe('/api/admin/metricas', () => {
  it('sem sessao: 401, e a api nem e chamada', async () => {
    expect((await read('')).status).toBe(401)
    expect((await mark('loja', true)).status).toBe(401)
    expect(received).toEqual([])
  })

  it('a dona da loja recebe o 403 da api, com a mensagem', async () => {
    session.token = 'dona'
    for (const response of [await read('?stores=real'), await mark('loja', true)]) {
      expect(response.status).toBe(403)
      expect(await response.json()).toEqual(FORBIDDEN)
    }
  })

  it('o Super Admin le com o filtro escolhido, e marca a loja certa', async () => {
    session.token = 'super-admin'
    expect((await read('?month=2026-12&stores=test')).status).toBe(200)
    expect((await mark('../usuarios', true)).status).toBe(204)
    expect(received.map(({ method, url, body }) => [method, url, body])).toEqual([
      ['GET', '/admin/metricas?month=2026-12&stores=test', undefined],
      ['PUT', '/admin/empresas/..%2Fusuarios/teste', { isTest: true }],
    ])
  })
})
