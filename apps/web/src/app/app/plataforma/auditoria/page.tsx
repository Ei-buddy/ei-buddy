import type { Metadata } from 'next'
import AuditoriaPessoas from '@/components/auditoria/AuditoriaPessoas'

/**
 * A auditoria de todas as lojas, na Plataforma — NR-251, DEC-033.
 *
 * A mesma tela da auditoria da loja, sobre a plataforma inteira. Quem barra e
 * a api (e o banco); o layout da secao so poupa quem nao e Super Admin de ver
 * uma tela que nao vai carregar.
 */
export const metadata: Metadata = {
  title: 'Auditoria da plataforma',
  description: 'Quem agiu em todas as lojas, e o que fez.',
}

export default function AuditoriaDaPlataformaPage() {
  return <AuditoriaPessoas plataforma />
}
