import type { NextRequest, NextResponse } from 'next/server'
import { createRequestLimit } from '@/lib/request-limit'
import { relayUsage } from '@/lib/usage-relay'

/**
 * O cadastro iniciado, antes do login — FR-031, NR-413. Sem sessao: mesmo que o
 * navegador mande o cookie, ele nao segue para a api.
 *
 * A api aceita dez por minuto do servidor do site. O teto por endereco impede que
 * uma pessoa so gaste os dez.
 */
const isWithinLimit = createRequestLimit({ perAddress: 3, total: 10 })

export const POST = (request: NextRequest): Promise<NextResponse> =>
  relayUsage(request, { path: '/usage-events/anonymous', isWithinLimit })
