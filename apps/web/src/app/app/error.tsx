'use client'

import ScreenErrorActions from '@/components/erros/ScreenErrorActions'
import { useScreenError } from '@/components/erros/use-screen-error'
import { Button } from '@/components/ui/Button'
import { Card, EmptyState, PageHeader } from '@/components/ui/UI'

/** Um erro que a tela nao tratou, com o painel em volta de pe — NR-308. */
export default function ErroNoPainel({ error, retry }: { error: unknown; retry: () => void }) {
  const { code, titleRef } = useScreenError(error)

  return (
    <>
      <PageHeader title="Não deu para abrir esta tela" titleRef={titleRef} />
      <Card>
        <EmptyState
          title="Algo deu errado do nosso lado"
          description="O que você já tinha salvado continua salvo. Tente de novo em instantes; se continuar, avise o suporte."
          action={
            <ScreenErrorActions
              key={code}
              code={code}
              onRetry={() => retry()}
              ActionButton={Button}
            />
          }
        />
      </Card>
    </>
  )
}
