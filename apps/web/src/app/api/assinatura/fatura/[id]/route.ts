import type { NextRequest } from 'next/server'
import { encaminhar } from '@/lib/bff'

/** A situacao de uma fatura, enquanto o QR esta aberto — NR-063. */
export async function GET(_request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params
  return encaminhar(`/assinatura/fatura/${encodeURIComponent(id)}`)
}
