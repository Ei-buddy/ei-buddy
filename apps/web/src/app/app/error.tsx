'use client'

import { useEffect } from 'react'
import { Button } from '@/components/ui/Button'
import { Card, EmptyState, PageHeader } from '@/components/ui/UI'
import { captureScreenError } from '@/lib/error-capture'

/** Um erro que a tela nao tratou, com o painel em volta de pe — NR-308. */
export default function ErroNoPainel({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error)
    captureScreenError(error)
  }, [error])

  return (
    <>
      <PageHeader title="Não deu para abrir esta tela" />
      <Card>
        <EmptyState
          title="Algo deu errado do nosso lado"
          description="Seus dados estão salvos. Tente de novo em instantes; se continuar, fale com a gente em Suporte."
          action={<Button onClick={() => retry()}>Tentar de novo</Button>}
        />
      </Card>
    </>
  )
}
