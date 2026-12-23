import type { NextRequest } from 'next/server'
import { encaminhar } from '@/lib/bff'

/** M1 a M7, o funil por loja e o custo de IA — NR-411. Quem nega e a api. */
export async function GET(request: NextRequest) {
  return encaminhar(`/admin/metricas${request.nextUrl.search}`)
}
