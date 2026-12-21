import type { NextRequest } from 'next/server'
import { corpoDe, encaminhar } from '@/lib/bff'

/** A situacao da assinatura da loja ativa — NR-216, RF-117. */
export async function GET() {
  return encaminhar('/assinatura')
}

/** Escolher (ou trocar) o plano — NR-063, NR-075. */
export async function POST(request: NextRequest) {
  return encaminhar('/assinatura', { method: 'POST', body: await corpoDe(request) })
}
