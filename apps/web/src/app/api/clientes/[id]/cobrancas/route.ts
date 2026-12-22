import { corpoDe, encaminhar } from '@/lib/bff'

/** A conversa abriu com a cobranca: registra data e canal — RF-069. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params

  return encaminhar(`/clientes/${encodeURIComponent(id)}/cobrancas`, {
    method: 'POST',
    body: await corpoDe(request),
  })
}
