import { NextRequest } from 'next/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { POST as payable } from '../../../contas-a-pagar/[id]/baixas/route'
import { POST as receivable } from './route'

/** A chave da tentativa passa pelo site ate a api — TRI-035. */

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => ({ value: 'sessao' }) }),
}))

afterEach(() => {
  vi.unstubAllGlobals()
})

const send = async (POST: typeof receivable, headers: Record<string, string>) => {
  const toApi: { url: string; headers: Headers }[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    toApi.push({ url, headers: new Headers(init.headers) })
    return Response.json({ id: 'baixa-1' }, { status: 200 })
  })
  const response = await POST(
    new NextRequest('https://exemplo.test/api', { method: 'POST', headers, body: '{}' }),
    { params: Promise.resolve({ id: 'titulo-1' }) },
  )
  return { status: response.status, call: toApi[0]! }
}

describe.each([
  ['contas-a-receber', receivable],
  ['contas-a-pagar', payable as unknown as typeof receivable],
])('POST /api/%s/[id]/baixas', (path, POST) => {
  it('repassa a chave e o 200 da baixa repetida', async () => {
    const { status, call } = await send(POST, { 'idempotency-key': 'chave-1' })

    expect(call.url).toContain(`/${path}/titulo-1/baixas`)
    expect(call.headers.get('idempotency-key')).toBe('chave-1')
    expect(status).toBe(200)
  })

  it('sem chave, nao inventa uma', async () => {
    const { call } = await send(POST, {})
    expect(call.headers.has('idempotency-key')).toBe(false)
  })
})
