import type { NextRequest } from 'next/server'
import { encaminhar } from '@/lib/bff'

/** O valor final do plano com o cupom, antes de assinar — RF-114. */
export async function GET(request: NextRequest, ctx: { params: Promise<{ codigo: string }> }) {
  const { codigo } = await ctx.params
  const plano = new URL(request.url).searchParams.get('plano') ?? ''
  return encaminhar(
    `/assinatura/cupom/${encodeURIComponent(codigo)}?plano=${encodeURIComponent(plano)}`,
  )
}
