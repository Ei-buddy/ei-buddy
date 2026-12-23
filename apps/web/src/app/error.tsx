'use client'

import { useEffect } from 'react'
import PaginaDeErro from '@/components/erros/PaginaDeErro'
import { captureScreenError } from '@/lib/error-capture'

/** Um erro que ninguem tratou, fora do painel — NR-308. */
export default function Erro({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error)
    captureScreenError(error)
  }, [error])

  return (
    <PaginaDeErro
      titulo="Algo deu errado do nosso lado"
      texto="Não foi nada que você fez. Tente de novo em instantes."
    >
      <button type="button" className="btn btnPrimary" onClick={() => retry()}>
        Tentar de novo
      </button>
    </PaginaDeErro>
  )
}
