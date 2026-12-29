import { useEffect, useRef, useState } from 'react'
import { Linking, Pressable, Text, View } from 'react-native'
import Botao from '@/components/ui/Botao'
import {
  aceitarDocumentosLegais,
  buscarPendenciasLegais,
  CAMINHO_DO_DOCUMENTO,
  type PendenciaLegal,
  ROTULO_DO_DOCUMENTO,
} from '@/lib/legal-api'
import { WEB_URL } from '@/lib/web-url'
import { cores, espaco, fonte, peso, raio } from '@/theme/tokens'
import { criarEstilos } from '@/theme/estilos'

/**
 * Documento legal novo, que pede aceite — RF-03, TRI-070. O mesmo aviso do site.
 *
 * Avisa e nao bloqueia: aceite arrancado como pedagio para voltar a vender nao e
 * consentimento livre (LGPD art. 5 XII). Tambem por isso falha de leitura nao mostra
 * nada: a pessoa trabalha, e o aviso volta na proxima vez que o app abrir.
 */
export default function LegalAcceptanceNotice({
  onPending,
}: {
  /** O que falta aceitar, toda vez que o servidor responde. */
  onPending?: (pending: PendenciaLegal[]) => void
}) {
  const [pending, setPending] = useState<PendenciaLegal[]>([])
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const notify = useRef(onPending)

  useEffect(() => {
    void (async () => {
      const r = await buscarPendenciasLegais()
      if (!r.ok) return
      setPending(r.dados.pendentes)
      notify.current?.(r.dados.pendentes)
    })()
  }, [])

  if (pending.length === 0) return null

  async function accept() {
    setSending(true)
    setError(null)
    const r = await aceitarDocumentosLegais()
    setSending(false)
    if (!r.ok) return setError(r.message)
    setPending(r.dados.pendentes)
    notify.current?.(r.dados.pendentes)
  }

  return (
    <View style={estilos.aviso} accessibilityLiveRegion="polite">
      <Text style={estilos.titulo} accessibilityRole="header">
        {pending.some((p) => p.versaoAceitaAntes !== undefined)
          ? 'Atualizamos nossos documentos'
          : 'Falta aceitar nossos documentos'}
      </Text>
      <Text style={estilos.texto}>Leia e confirme abaixo.</Text>
      {pending.map(({ type }) => (
        <Pressable
          key={type}
          onPress={() => void Linking.openURL(`${WEB_URL}${CAMINHO_DO_DOCUMENTO[type]}`)}
          style={estilos.link}
          accessibilityRole="link"
          accessibilityHint="Abre o documento no navegador"
        >
          <Text style={estilos.linkTexto}>{ROTULO_DO_DOCUMENTO[type]}</Text>
        </Pressable>
      ))}
      {error === null ? null : (
        <Text style={estilos.erro} accessibilityRole="alert">
          {error}
        </Text>
      )}
      <Botao onPress={() => void accept()} carregando={sending} largura>
        Li e aceito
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
  erro: { fontSize: fonte.corpo, color: cores.erro },
}))
