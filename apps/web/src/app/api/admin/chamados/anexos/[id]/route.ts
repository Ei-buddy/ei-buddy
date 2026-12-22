import { encaminharArquivo } from '@/lib/bff'

/** O anexo de um chamado, visto pelo Super Admin — NR-285. */
export async function GET(_request: Request, ctx: RouteContext<'/api/admin/chamados/anexos/[id]'>) {
  const { id } = await ctx.params
  return encaminharArquivo(`/admin/chamados/anexos/${encodeURIComponent(id)}`)
}
