import type { NextRequest } from 'next/server'
import { corpoDe, encaminhar } from '@/lib/bff'

/** Registra que a pessoa viu o aviso — NR-415. */
export async function POST(request: NextRequest) {
  return encaminhar('/legal/aviso-de-mudanca/visto', {
    method: 'POST',
    body: await corpoDe(request),
  })
}
