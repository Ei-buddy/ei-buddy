import { NextResponse, type NextRequest } from 'next/server'
import { createRequestLimit } from '@/lib/request-limit'
import { SESSION_COOKIE } from '@/lib/session'
import { relayUsage } from '@/lib/usage-relay'

/**
 * Os eventos de uso das telas com a conta aberta — NR-413. Loja e pessoa sao as da
 * sessao: a pagina nao as informa.
 */

/** Uma loja inteira pode dividir a mesma internet; por pessoa, quem limita e a api. */
const isWithinLimit = createRequestLimit({ perAddress: 120, total: 1_200 })

export async function POST(request: NextRequest): Promise<NextResponse> {
  const token = request.cookies.get(SESSION_COOKIE)?.value
  if (token === undefined) return new NextResponse(null, { status: 204 })
  return relayUsage(request, { path: '/usage-events', isWithinLimit, token })
}
