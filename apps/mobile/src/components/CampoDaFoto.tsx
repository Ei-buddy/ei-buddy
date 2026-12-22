import { useState } from 'react'
import { Text, View } from 'react-native'
import FotoDoProduto from '@/components/FotoDoProduto'
import Botao from '@/components/ui/Botao'
import { type ArquivoLocal, escolherImagem, LADO_DA_FOTO } from '@/lib/arquivos-api'
import { criarEstilos } from '@/theme/estilos'
import { cores, espaco, fonte } from '@/theme/tokens'

/**
 * A foto no cadastro: a que o produto ja tem, uma nova que ainda nao subiu, ou
 * nenhuma. A nova so e enviada ao salvar — o mesmo desenho do site (NR-285).
 */
export type FotoEscolhida =
  | { readonly tipo: 'nenhuma' }
  | { readonly tipo: 'atual'; readonly id: string }
  | { readonly tipo: 'nova'; readonly arquivo: ArquivoLocal }

export default function CampoDaFoto({
  foto,
  onChange,
}: {
  foto: FotoEscolhida
  onChange: (foto: FotoEscolhida) => void
}) {
  const [erro, setErro] = useState<string | null>(null)
  const [abrindo, setAbrindo] = useState(false)

  async function escolher(origem: 'camera' | 'galeria') {
    setErro(null)
    setAbrindo(true)
    const r = await escolherImagem(origem, LADO_DA_FOTO)
    setAbrindo(false)
    if (!r.ok) setErro(r.erro)
    else if (r.arquivo !== null) onChange({ tipo: 'nova', arquivo: r.arquivo })
  }

  return (
    <View style={estilos.campo}>
      <FotoDoProduto
        fotoId={foto.tipo === 'atual' ? foto.id : null}
        local={foto.tipo === 'nova' ? foto.arquivo.uri : undefined}
        tamanho={96}
      />
      <View style={estilos.acoes}>
        <Botao variante="secundario" desabilitado={abrindo} onPress={() => void escolher('camera')}>
          Tirar foto
        </Botao>
        <Botao
          variante="secundario"
          desabilitado={abrindo}
          onPress={() => void escolher('galeria')}
        >
          Escolher da galeria
        </Botao>
        {foto.tipo !== 'nenhuma' ? (
          <Botao variante="fantasma" onPress={() => onChange({ tipo: 'nenhuma' })}>
            Remover foto
          </Botao>
        ) : null}
        {erro !== null ? (
          <Text style={estilos.erro} accessibilityRole="alert">
            {erro}
          </Text>
        ) : null}
      </View>
    </View>
  )
}

const estilos = criarEstilos(() => ({
  campo: { flexDirection: 'row', alignItems: 'flex-start', gap: espaco.md },
  acoes: { flex: 1, gap: espaco.sm },
  erro: { color: cores.erro, fontSize: fonte.micro },
}))
