import { corpoDe, encaminhar } from '@/lib/bff'

/** Registra um Pix ja feito a um Parceiro — NR-279. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return encaminhar(`/admin/parceiros/${encodeURIComponent(id)}/repasses`, {
    method: 'POST',
    body: await corpoDe(request),
  })
}
