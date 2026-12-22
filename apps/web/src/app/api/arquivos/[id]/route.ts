import { encaminharArquivo } from '@/lib/bff'

/** O conteudo de um arquivo da loja — NR-285. */
export async function GET(_request: Request, ctx: RouteContext<'/api/arquivos/[id]'>) {
  const { id } = await ctx.params
  return encaminharArquivo(`/arquivos/${encodeURIComponent(id)}`)
}
