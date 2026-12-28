import { useEffect, useState } from 'react'
import { Linking, Pressable, Text, View } from 'react-native'
import Botao from '@/components/ui/Botao'
import {
  ANNOUNCED_CHANGE_PATH,
  effectiveDateOf,
  fetchPolicyChangeNotice,
  markPolicyChangeSeen,
  type PolicyChange,
} from '@/lib/legal-api'
import { WEB_URL } from '@/lib/web-url'
import { cores, espaco, fonte, peso, raio } from '@/theme/tokens'
import { criarEstilos } from '@/theme/estilos'

/**
 * Aviso de que a Politica VAI mudar — NR-415, FR-034. O mesmo do site.
 *
 * So na tela principal, por onde todo mundo entra: no balcao ele apareceria no meio de
 * uma venda. So conta como visto quem toca em "Entendi"; aparecer nao basta.
 */
export default function PolicyChangeNotice() {
  const [change, setChange] = useState<PolicyChange | null>(null)

  useEffect(() => {
    void (async () => {
      const r = await fetchPolicyChangeNotice()
      if (r.ok) setChange(r.dados.change)
    })()
  }, [])

  if (change === null) return null

  async function acknowledge(version: string) {
    /* Fecha antes da resposta: sem sinal, o aviso nao fica preso na tela. Sem o
       registro, ele volta na proxima vez que o app abrir. */
    setChange(null)
    const r = await markPolicyChangeSeen(version)
    if (r.ok) setChange(r.dados.change)
  }

  return (
    <View style={estilos.aviso} accessibilityLiveRegion="polite">
      <Text style={estilos.titulo} accessibilityRole="header">
        A Política de Privacidade muda em {effectiveDateOf(change.version)}
      </Text>
      <Text style={estilos.texto}>{change.summary}</Text>
      <Pressable
        onPress={() => void Linking.openURL(`${WEB_URL}${ANNOUNCED_CHANGE_PATH}`)}
        style={estilos.link}
        accessibilityRole="link"
        accessibilityHint="Abre a política no navegador"
      >
        <Text style={estilos.linkTexto}>Ver o que muda</Text>
      </Pressable>
      <Botao onPress={() => void acknowledge(change.version)} largura>
        Entendi
      </Botao>
    </View>
  )
}

const estilos = criarEstilos(() => ({
  aviso: {
    padding: espaco.lg,
    borderWidth: 1,
    borderColor: cores.atencao,
    borderRadius: raio.md,
    backgroundColor: cores.atencaoFundo,
    gap: espaco.sm,
  },
  titulo: { fontSize: fonte.medio, fontWeight: peso.forte, color: cores.texto },
  texto: { fontSize: fonte.corpo, lineHeight: 20, color: cores.texto },
  /* 48 de altura: o alvo de toque do resto do app. */
  link: { minHeight: 48, justifyContent: 'center' },
  linkTexto: {
    fontSize: fonte.corpo,
    fontWeight: peso.forte,
    color: cores.texto,
    textDecorationLine: 'underline',
  },
}))
