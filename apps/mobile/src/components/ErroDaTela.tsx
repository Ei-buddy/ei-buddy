import { useEffect, useMemo, useRef, useState } from 'react'
import { AccessibilityInfo, Platform, Text, View } from 'react-native'
import { useRouter, type ErrorBoundaryProps } from 'expo-router'
import TelaDeErro from '@/components/TelaDeErro'
import Botao from '@/components/ui/Botao'
import { captureScreenFailure, type ScreenFailure } from '@/lib/error-capture'
import { reportScreen, type ReportOutcome } from '@/lib/screen-report'
import { trackUsage } from '@/lib/usage-events'
import { criarEstilos } from '@/theme/estilos'
import { cores, espaco, fonte, peso } from '@/theme/tokens'

type ReportState = ReportOutcome | { readonly status: 'idle' | 'sending' }

const REPORT_LABEL: Partial<Record<ReportState['status'], string>> = {
  sending: 'Avisando o suporte...',
  sent: 'Suporte avisado',
}

function messageOf(report: ReportState): string {
  switch (report.status) {
    case 'idle':
      return ''
    case 'sending':
      return 'Enviando o aviso...'
    case 'sent':
      return `Aviso enviado. O chamado é o ${report.protocol}, e a resposta chega em Suporte.`
    case 'not-sent':
      return 'O aviso não saiu. Toque em "Avisar o suporte" outra vez ou guarde o código e mande depois, em Suporte.'
    case 'signed-out':
      return 'O aviso não saiu, porque você não está na sua conta. Guarde o código, entre e conte o que houve em Suporte.'
    case 'refused':
      return `O aviso não saiu. ${report.reason} Guarde o código e passe para quem cuida da loja.`
  }
}

/**
 * O que aparece quando uma tela quebra — NR-309, NR-404.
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
  const titleRef = useRef<Text>(null)
  /* Preso ao erro: o que foi lancado sem ser objeto ganharia outro codigo a cada
     desenho. */
  const failure = useMemo(() => captureScreenFailure(error), [error])

  useEffect(() => trackUsage('error_screen_viewed', failure.screen), [failure])

  useEffect(() => {
    console.error(error)
  }, [error])

  useEffect(() => {
    /* Sem isto o leitor de tela fica no botao que sumiu. Nao existe no navegador. */
    if (Platform.OS === 'web' || titleRef.current === null) return
    AccessibilityInfo.sendAccessibilityEvent(titleRef.current, 'focus')
  }, [failure])

  return (
    <TelaDeErro
      titulo="Algo deu errado do nosso lado"
      texto="Não foi nada que você fez. Tente de novo; se continuar, feche o app e abra outra vez."
      tituloRef={titleRef}
    >
      <Botao largura onPress={() => void retry()}>
        Tentar de novo
      </Botao>
      <SupportReport key={failure.code} failure={failure} />
      {comVolta ? (
        <Botao largura variante="secundario" onPress={() => router.replace('/')}>
          Ir para o início
        </Botao>
      ) : null}
    </TelaDeErro>
  )
}

/** O botao de avisar, o resultado do aviso e o codigo do erro. */
function SupportReport({ failure }: { failure: ScreenFailure }) {
  const [report, setReport] = useState<ReportState>({ status: 'idle' })
  const message = messageOf(report)

  useEffect(() => {
    /* A regiao viva so existe no Android; no iPhone o resultado e dito aqui. */
    if (Platform.OS === 'ios' && message !== '') AccessibilityInfo.announceForAccessibility(message)
  }, [message])

  async function sendReport() {
    setReport({ status: 'sending' })
    setReport(await reportScreen(failure))
  }

  return (
    <>
      <Botao
        largura
        variante="secundario"
        carregando={report.status === 'sending'}
        desabilitado={report.status === 'sent'}
        onPress={() => void sendReport()}
      >
        {REPORT_LABEL[report.status] ?? 'Avisar o suporte'}
      </Botao>
      {/* Sempre na tela: regiao que nasce ja com texto nao e lida. */}
      <View accessibilityLiveRegion="polite">
        {message === '' ? null : <Text style={estilos.resultado}>{message}</Text>}
      </View>
      <Text style={estilos.apoio}>
        Código do erro:{' '}
        <Text selectable style={estilos.codigo}>
          {failure.code}
        </Text>
      </Text>
      <Text style={estilos.apoio}>
        O aviso leva só o código, o nome da tela e a versão do app. Nada do que você digitou.
      </Text>
    </>
  )
}

const estilos = criarEstilos(() => ({
  resultado: {
    color: cores.texto,
    fontSize: fonte.corpo,
    fontWeight: peso.forte,
    textAlign: 'center',
  },
  apoio: {
    color: cores.textoFraco,
    fontSize: fonte.pequeno,
    textAlign: 'center',
    marginTop: espaco.xs,
  },
  codigo: { color: cores.texto },
}))
