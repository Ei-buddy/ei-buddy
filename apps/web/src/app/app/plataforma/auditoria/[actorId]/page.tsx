import type { Metadata } from 'next'
import TrilhaDaPessoa from '@/components/auditoria/TrilhaDaPessoa'

/** O que UMA pessoa fez em todas as lojas — NR-251, DEC-033. */
export const metadata: Metadata = {
  title: 'Auditoria da plataforma',
}

export default async function TrilhaDaPessoaNaPlataformaPage({
  params,
}: PageProps<'/app/plataforma/auditoria/[actorId]'>) {
  const { actorId } = await params

  return <TrilhaDaPessoa actorId={actorId} plataforma />
}
