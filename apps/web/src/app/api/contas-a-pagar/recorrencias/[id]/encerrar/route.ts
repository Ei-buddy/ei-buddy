import { encaminhar } from '@/lib/bff'

/** Encerra a recorrencia: as proximas saem, as pagas e as vencidas ficam — RF-058. */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return encaminhar(`/contas-a-pagar/recorrencias/${encodeURIComponent(id)}/encerrar`, {
    method: 'POST',
  })
}
