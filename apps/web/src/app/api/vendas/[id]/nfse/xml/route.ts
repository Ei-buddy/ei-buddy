import type { NextRequest } from 'next/server'
import { encaminharArquivo } from '@/lib/bff'

/** O XML da NFS-e da venda — RNF-037, NR-267. */
export async function GET(_request: NextRequest, ctx: RouteContext<'/api/vendas/[id]/nfse/xml'>) {
  const { id } = await ctx.params
  return encaminharArquivo(`/vendas/${encodeURIComponent(id)}/nfse/xml`)
}
