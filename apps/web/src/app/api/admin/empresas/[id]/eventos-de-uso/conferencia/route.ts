import { encaminhar } from '@/lib/bff'

/** Pergunta ao servico de medicao se a exclusao ja terminou — NR-416. */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return encaminhar(`/admin/empresas/${encodeURIComponent(id)}/eventos-de-uso/conferencia`, {
    method: 'POST',
    /* O servico tem 10 s para responder a api. */
    timeoutMs: 20_000,
  })
}
