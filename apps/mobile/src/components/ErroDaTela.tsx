import { useEffect } from 'react'
import { useRouter, type ErrorBoundaryProps } from 'expo-router'
import TelaDeErro from '@/components/TelaDeErro'
import Botao from '@/components/ui/Botao'
import { captureScreenError } from '@/lib/error-capture'

/**
 * O que aparece quando uma tela quebra — NR-309.
 *
 * Um layout que exporta isto como `ErrorBoundary` segura o erro de tudo que
 * esta dentro dele. `comVolta` so serve para os layouts de DENTRO: o de fora
 * continua montado e consegue navegar. No da raiz nao ha para onde ir.
 */
export default function ErroDaTela({
  error,
  retry,
  comVolta = false,
}: ErrorBoundaryProps & { comVolta?: boolean }) {
  const router = useRouter()

  useEffect(() => {
    console.error(error)
    captureScreenError(error)
  }, [error])

  return (
    <TelaDeErro
      titulo="Algo deu errado do nosso lado"
      texto="Não foi nada que você fez. Tente de novo; se continuar, feche o app e abra outra vez."
    >
      <Botao largura onPress={() => void retry()}>
        Tentar de novo
      </Botao>
      {comVolta ? (
        <Botao largura variante="secundario" onPress={() => router.replace('/')}>
          Ir para o início
        </Botao>
      ) : null}
    </TelaDeErro>
  )
}
