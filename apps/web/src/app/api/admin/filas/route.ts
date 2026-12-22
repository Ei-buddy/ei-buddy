import type { NextRequest } from 'next/server'
import { corpoDe, encaminhar } from '@/lib/bff'

/** As filas do sistema e o que falhou nelas — RNF-062. */
export async function GET() {
  return encaminhar('/admin/filas')
}

/** Tentar de novo ou descartar. */
export async function POST(request: NextRequest) {
  return encaminhar('/admin/filas', { method: 'POST', body: await corpoDe(request) })
}
