import { encaminhar } from '@/lib/bff'

/** A mensagem de cobranca pronta — US-033. `?titulo=` cobra um titulo so. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const titulo = new URL(request.url).searchParams.get('titulo')
  const busca = titulo === null ? '' : `?titulo=${encodeURIComponent(titulo)}`

  return encaminhar(`/clientes/${encodeURIComponent(id)}/cobranca${busca}`)
}
