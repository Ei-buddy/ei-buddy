import type { ReactNode } from 'react'
import { Image, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { cores, espaco, fonte, peso } from '@/theme/tokens'
import { criarEstilos } from '@/theme/estilos'

/**
 * A tela inteira de "nao encontrada" e de "algo deu errado" — NR-309.
 *
 * Sem ela o app mostrava a do Expo: em ingles, em fundo preto, com um link
 * para o mapa das rotas. E o par de `PaginaDeErro` no site (NR-308).
 */
export default function TelaDeErro({
  titulo,
  texto,
  children,
}: {
  titulo: string
  texto: string
  /** O que fazer agora: ao menos um caminho de volta. */
  children: ReactNode
}) {
  return (
    <SafeAreaView style={estilos.tela}>
      <Image
        source={require('../../assets/buddy.png')}
        style={estilos.buddy}
        resizeMode="contain"
        accessible={false}
      />
      <Text style={estilos.titulo} accessibilityRole="header">
        {titulo}
      </Text>
      <Text style={estilos.texto}>{texto}</Text>
      <View style={estilos.acoes}>{children}</View>
    </SafeAreaView>
  )
}

const estilos = criarEstilos(() => ({
  tela: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: espaco.xl,
    gap: espaco.md,
    backgroundColor: cores.fundo,
  },
  buddy: { width: 111, height: 150 },
  titulo: {
    color: cores.texto,
    fontSize: fonte.titulo,
    fontWeight: peso.pesado,
    textAlign: 'center',
  },
  texto: { color: cores.textoFraco, fontSize: fonte.medio, textAlign: 'center', maxWidth: 340 },
  acoes: { alignSelf: 'stretch', gap: espaco.sm, marginTop: espaco.md },
}))
