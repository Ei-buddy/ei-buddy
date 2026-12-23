import { encaminhar } from '@/lib/bff'

/** Apaga do servico de medicao os eventos de uso de uma loja encerrada — NR-416. */
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return encaminhar(`/admin/empresas/${encodeURIComponent(id)}/eventos-de-uso`, {
    method: 'DELETE',
    /* A api esvazia a fila (8 s) e fala duas vezes com o servico (10 s cada). */
    timeoutMs: 40_000,
  })
}
