import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

export const metadata: Metadata = { title: 'Página não encontrada' }

/**
 * Qualquer endereco do painel que nao existe — NR-308. So para a resposta vir do
 * `not-found` DO PAINEL, com a barra lateral: sem esta rota o Next usaria o da
 * raiz, que e a pagina publica.
 */
export default function EnderecoDesconhecido() {
  notFound()
}
