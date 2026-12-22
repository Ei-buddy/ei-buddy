import type { NextRequest } from 'next/server'
import { encaminharEnvio } from '@/lib/bff'

/** Enviar foto de produto ou anexo de chamado — NR-285. O corpo e o arquivo. */
export async function POST(request: NextRequest) {
  const query = new URLSearchParams({
    purpose: request.nextUrl.searchParams.get('purpose') ?? '',
    fileName: request.nextUrl.searchParams.get('fileName') ?? '',
  })
  return encaminharEnvio(`/arquivos?${query.toString()}`, request)
}
