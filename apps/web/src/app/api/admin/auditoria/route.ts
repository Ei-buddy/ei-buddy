import type { NextRequest } from 'next/server'
import { encaminhar } from '@/lib/bff'

/**
 * Trilha de auditoria de todas as lojas, para o Super Admin — NR-251, DEC-033.
 *
 * Os filtros seguem como vieram, como na trilha da loja: quem valida e a api,
 * e quem confere se a pessoa e Super Admin tambem.
 */
export async function GET(request: NextRequest) {
  return encaminhar(`/admin/auditoria${request.nextUrl.search}`)
}
