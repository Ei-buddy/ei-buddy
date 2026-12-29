import { corpoDe, encaminhar } from '@/lib/bff'

/** Marca ou desmarca a loja como de teste — NR-411. */
export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return encaminhar(`/admin/empresas/${encodeURIComponent(id)}/teste`, {
    method: 'PUT',
    body: await corpoDe(request),
  })
}
