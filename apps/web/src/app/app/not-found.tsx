import type { Metadata } from 'next'
import { ButtonLink } from '@/components/ui/Button'
import { Card, EmptyState, PageHeader } from '@/components/ui/UI'

export const metadata: Metadata = { title: 'Página não encontrada' }

/**
 * Nao encontrada DENTRO do painel — NR-308: a barra lateral continua ali, e a
 * pessoa segue para onde queria sem recomecar.
 *
 * O texto serve aos dois casos (o endereco nao existe; a venda foi de outra loja)
 * sem dizer qual foi: confirmar que a venda existe em algum lugar vazaria isso.
 */
export default function NaoEncontradaNoPainel() {
  return (
    <>
      <PageHeader title="Página não encontrada" />
      <Card>
        <EmptyState
          title="Não encontramos o que você procura"
          description="O endereço pode ter mudado, ou o registro não é desta loja. Use o menu ou volte para a tela principal."
          action={<ButtonLink href="/app">Ir para a tela principal</ButtonLink>}
        />
      </Card>
    </>
  )
}
