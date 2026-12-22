import { useRouter } from 'expo-router'
import TelaDeErro from '@/components/TelaDeErro'
import Botao from '@/components/ui/Botao'

/** Um link que nao leva a nenhuma tela do app — NR-309. */
export default function NaoEncontrada() {
  const router = useRouter()

  return (
    <TelaDeErro
      titulo="Tela não encontrada"
      texto="Este link não existe ou mudou de lugar. Volte para o início e siga por lá."
    >
      {/* A entrada decide: painel para quem esta na conta, login para quem nao esta. */}
      <Botao largura onPress={() => router.replace('/')}>
        Ir para o início
      </Botao>
    </TelaDeErro>
  )
}
