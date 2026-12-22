import type { Metadata } from 'next'
import Link from 'next/link'
import PaginaDeErro from '@/components/erros/PaginaDeErro'

export const metadata: Metadata = { title: 'Página não encontrada' }

/** Endereco que nao existe, fora do painel — NR-308. */
export default function NaoEncontrada() {
  return (
    <PaginaDeErro
      titulo="Página não encontrada"
      texto="Este endereço não existe ou mudou de lugar. Confira o link ou volte para o início."
    >
      <Link href="/" className="btn btnPrimary">
        Ir para o início
      </Link>
      <Link href="/login" className="btn btnGhost">
        Entrar na minha loja
      </Link>
    </PaginaDeErro>
  )
}
