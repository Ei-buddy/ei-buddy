import { useEffect, useState } from 'react'
import { Image, View } from 'react-native'
import Icone from '@/components/ui/Icone'
import { caminhoDoArquivo, fonteDaImagem } from '@/lib/arquivos-api'
import { lerToken } from '@/lib/session'
import { criarEstilos } from '@/theme/estilos'
import { cores, raio } from '@/theme/tokens'

/**
 * A foto do produto, ou o icone quando nao ha — NR-285.
 *
 * Fora do leitor de tela: em toda tela que a mostra, o nome do produto esta
 * escrito ao lado. `local` e a foto escolhida que ainda nao subiu.
 */
export default function FotoDoProduto({
  fotoId,
  local,
  tamanho,
}: {
  fotoId: string | null
  local?: string | undefined
  tamanho: number
}) {
  const token = useToken()
  const [falhou, setFalhou] = useState<string | null>(null)

  const fonte =
    local !== undefined
      ? { uri: local }
      : fotoId !== null && token !== null && falhou !== fotoId
        ? fonteDaImagem(caminhoDoArquivo(fotoId), token)
        : null

  return (
    <View
      style={[estilos.quadro, { width: tamanho, height: tamanho }]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {fonte === null ? (
        <Icone nome="catalogo" tamanho={Math.round(tamanho * 0.42)} />
      ) : (
        <Image
          source={fonte}
          style={estilos.imagem}
          resizeMode="cover"
          onError={() => setFalhou(fotoId)}
        />
      )}
    </View>
  )
}

/** O token da sessao, para a imagem ir com ele. Nulo ate ler o armazenamento. */
export function useToken(): string | null {
  const [token, setToken] = useState<string | null>(null)
  useEffect(() => {
    let cancelado = false
    void lerToken().then((t) => {
      if (!cancelado) setToken(t)
    })
    return () => {
      cancelado = true
    }
  }, [])
  return token
}

const estilos = criarEstilos(() => ({
  quadro: {
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    borderRadius: raio.sm,
    backgroundColor: cores.campo,
  },
  imagem: { width: '100%', height: '100%' },
}))
