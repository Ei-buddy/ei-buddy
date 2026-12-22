import { useState } from 'react'
import { Text, View } from 'react-native'
import { fonte, cores, espaco } from '@/theme/tokens'
import { criarEstilos } from '@/theme/estilos'
import Botao from './Botao'

/** Quantos entram por vez. Cinquenta passa da tela de qualquer celular. */
const POR_VEZ = 50

/**
 * Uma lista longa, desenhada em partes — NR-298.
 *
 * `FlatList` nao serve dentro das sanfonas: ela so economiza quando e quem rola, e
 * ali quem rola e a pagina. Com milhares de titulos a tela travava ao abrir;
 * assim ela abre com os primeiros, e quem quer mais pede.
 */
export default function EmPartes<T>({
  itens,
  children,
}: {
  itens: readonly T[]
  children: (item: T) => React.ReactElement
}) {
  const [quantos, setQuantos] = useState(POR_VEZ)
  const faltam = itens.length - quantos

  return (
    <View>
      {itens.slice(0, quantos).map(children)}
      {faltam > 0 ? (
        <View style={estilos.rodape}>
          <Text style={estilos.texto}>
            Mostrando {quantos} de {itens.length}
          </Text>
          <Botao variante="secundario" onPress={() => setQuantos(quantos + POR_VEZ)}>
            Mostrar mais
          </Botao>
        </View>
      ) : null}
    </View>
  )
}

const estilos = criarEstilos(() => ({
  rodape: { alignItems: 'center', gap: espaco.sm, paddingTop: espaco.md },
  texto: { fontSize: fonte.micro, color: cores.textoFraco },
}))
