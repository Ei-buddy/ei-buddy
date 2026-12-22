import { useFocusEffect } from 'expo-router'
import { useCallback, useState } from 'react'
import { ScrollView, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import Cabecalho from '@/components/Cabecalho'
import ConfirmarModal from '@/components/ConfirmarModal'
import Botao from '@/components/ui/Botao'
import Sanfona from '@/components/ui/Sanfona'
import { Vazio } from '@/components/ui/Cartao'
import {
  cancelarAssinatura,
  carregarAssinatura,
  carregarFatura,
  carregarPlanos,
  consequenciaDeCancelar,
  planoDaLoja,
  reaisDeCentavos,
  resumoDaAssinatura,
  resumoDaFatura,
  type Fatura,
  type PaginaDePlanos,
  type SituacaoDaAssinatura,
  type Tom,
} from '@/lib/assinatura-api'
import { cores, espaco, fonte, peso, raio, vidro } from '@/theme/tokens'
import { criarEstilos } from '@/theme/estilos'

/**
 * O que a assinatura inclui — o mesmo do site
 * (`apps/web/src/content/site.ts`, `planos.features`). Os planos so mudam na
 * nota fiscal; o resto e igual.
 */
const INCLUI = [
  'Empresa, clientes, produtos e estoque',
  'Vendas, caixa e financeiro completo',
  'CRM em quadro Kanban e agenda com lembrete de compromisso',
  'Assistente de IA pelo WhatsApp',
  'Importação de clientes e produtos por planilha',
  'Exportação completa dos seus dados quando quiser',
]

/**
 * Assinatura — NR-216, NR-063, NR-075.
 *
 * A SITUACAO, o plano da loja e a FATURA em aberto vem do servidor
 * (`GET /assinatura`, `/assinatura/planos`, `/assinatura/fatura`); a tela nao
 * guarda preco nenhum.
 *
 * O app nao vende: sem lista de planos, sem Pix e sem apontar para outro lugar
 * de compra. Vender dentro do app exigiria o pagamento da Apple e do Google, e
 * mandar comprar fora reprova na analise das duas lojas (NR-283). Fica so o que
 * a pessoa precisa saber: em que situacao esta, quanto e quando vence. E pode
 * CANCELAR por aqui (NR-305): sair nao e venda, e quem so usa o app nao pode
 * depender do computador para parar de pagar.
 */
export default function Assinatura() {
  const [situacao, setSituacao] = useState<SituacaoDaAssinatura | null>(null)
  const [pagina, setPagina] = useState<PaginaDePlanos | null>(null)
  const [fatura, setFatura] = useState<Fatura | null>(null)
  const [erro, setErro] = useState<string | null>(null)
  const [erroDaFatura, setErroDaFatura] = useState<string | null>(null)

  const [confirmando, setConfirmando] = useState(false)
  const [cancelando, setCancelando] = useState(false)
  const [erroAoCancelar, setErroAoCancelar] = useState<string | null>(null)

  const carregar = useCallback(async (aindaVale: () => boolean) => {
    const [s, p, f] = await Promise.all([carregarAssinatura(), carregarPlanos(), carregarFatura()])
    if (!aindaVale()) return
    if (s.ok) {
      setErro(null)
      setSituacao(s.dados)
    } else {
      setErro(s.erro)
    }
    if (p.ok) setPagina(p.dados)
    if (f.ok) {
      setErroDaFatura(null)
      setFatura(f.dados)
    } else {
      setErroDaFatura(f.erro)
    }
  }, [])

  /* De novo a cada vez que a tela volta ao foco: a pessoa pode ter pago pelo
     site e voltado para o app. */
  useFocusEffect(
    useCallback(() => {
      let vale = true
      void carregar(() => vale)
      return () => {
        vale = false
      }
    }, [carregar]),
  )

  async function cancelar() {
    setCancelando(true)
    setErroAoCancelar(null)
    const r = await cancelarAssinatura()
    setCancelando(false)
    setConfirmando(false)
    if (r.ok) await carregar(() => true)
    else setErroAoCancelar(r.erro)
  }

  const resumo = situacao === null ? null : resumoDaAssinatura(situacao)
  const plano = pagina === null ? null : planoDaLoja(pagina)
  const assinatura = pagina?.subscription ?? null
  const subtitulo =
    plano === null
      ? 'situação da sua conta'
      : `${plano.name} · ${reaisDeCentavos(plano.monthlyPriceCents)}/mês`
  const resumoFatura = fatura === null ? null : resumoDaFatura(fatura)

  return (
    <SafeAreaView style={estilos.tela} edges={['top']}>
      <Cabecalho titulo="Assinatura" subtitulo={subtitulo} />

      <ScrollView contentContainerStyle={estilos.conteudo}>
        <View
          style={[estilos.estado, resumo !== null && estiloDoTom(resumo.tom)]}
          accessibilityLabel="Situação da assinatura"
        >
          <Text style={estilos.situacaoRotulo}>Situação</Text>
          <Text style={estilos.estadoValor}>
            {resumo?.rotulo ?? (erro === null ? 'Carregando...' : 'Não deu para carregar')}
          </Text>
          <Text style={estilos.situacaoApoio}>{resumo?.detalhe ?? erro ?? ''}</Text>
        </View>

        <View style={estilos.situacao}>
          <Text style={estilos.situacaoRotulo}>Plano atual</Text>
          <Text style={estilos.situacaoValor}>
            {plano === null ? 'Nenhum' : reaisDeCentavos(plano.monthlyPriceCents)}
          </Text>
          <Text style={estilos.situacaoApoio}>
            {plano === null
              ? 'a loja ainda não tem um plano'
              : `${plano.name} · ${plano.description}`}
          </Text>
          {pagina?.signupCoupon ? (
            <Text style={estilos.situacaoApoio}>
              Cupom {pagina.signupCoupon.code} do cadastro:{' '}
              {String(pagina.signupCoupon.discountPercent).replace('.', ',')}% de desconto na
              primeira mensalidade
            </Text>
          ) : null}
        </View>

        {resumoFatura !== null ? (
          <View
            style={[estilos.estado, estiloDoTom(resumoFatura.tom)]}
            accessibilityLabel="Fatura em aberto"
          >
            <Text style={estilos.situacaoRotulo}>Fatura da mensalidade</Text>
            <Text style={estilos.faturaValor}>{resumoFatura.titulo}</Text>
            <Text style={estilos.situacaoApoio}>{resumoFatura.detalhe}</Text>
          </View>
        ) : (
          <Vazio
            titulo="Nenhuma fatura em aberto"
            descricao={
              erroDaFatura ??
              (plano === null
                ? 'A primeira fatura aparece aqui quando a loja tiver um plano.'
                : 'Tudo pago por enquanto.')
            }
          />
        )}

        <Text style={estilos.semVenda}>Não é possível contratar nem trocar de plano pelo app.</Text>

        <Sanfona titulo="O que a assinatura inclui" resumo="todos os módulos">
          {INCLUI.map((item) => (
            <View key={item} style={estilos.beneficio}>
              <Text style={estilos.beneficioMarca}>✓</Text>
              <Text style={estilos.beneficioTexto}>{item}</Text>
            </View>
          ))}
        </Sanfona>

        {plano !== null && assinatura !== null && pagina?.available ? (
          <View style={estilos.cancelar}>
            <Text style={estilos.semVenda}>
              Sem fidelidade e sem multa. {consequenciaDeCancelar(assinatura)}
            </Text>
            {erroAoCancelar !== null ? (
              <Text style={estilos.erroAoCancelar} accessibilityRole="alert">
                {erroAoCancelar}
              </Text>
            ) : null}
            <Botao variante="secundario" onPress={() => setConfirmando(true)} largura>
              Cancelar assinatura
            </Botao>
          </View>
        ) : null}
      </ScrollView>

      {confirmando && assinatura !== null ? (
        <ConfirmarModal
          titulo="Cancelar a assinatura?"
          mensagem={consequenciaDeCancelar(assinatura)}
          rotuloConfirmar="Cancelar"
          perigo
          processando={cancelando}
          onConfirmar={() => void cancelar()}
          onFechar={() => setConfirmando(false)}
        />
      ) : null}
    </SafeAreaView>
  )
}

function estiloDoTom(tom: Tom) {
  if (tom === 'warning') return estilos.estadoAtencao
  if (tom === 'negative') return estilos.estadoErro
  return null
}

const estilos = criarEstilos(() => ({
  estado: {
    ...vidro.peca,
    padding: espaco.lg,
    borderRadius: raio.md,
    gap: espaco.xs,
  },
  estadoAtencao: {
    borderWidth: 1,
    borderColor: cores.atencao,
    backgroundColor: cores.atencaoFundo,
  },
  estadoErro: { borderWidth: 1, borderColor: cores.erro, backgroundColor: cores.erroFundo },
  estadoValor: { fontSize: fonte.titulo, fontWeight: peso.pesado, color: cores.texto },
  faturaValor: { fontSize: fonte.pequeno, fontWeight: peso.forte, color: cores.texto },

  tela: { flex: 1, backgroundColor: cores.fundo },
  conteudo: { padding: espaco.lg, gap: espaco.md, paddingBottom: espaco.xxl },

  situacao: {
    ...vidro.peca,
    padding: espaco.lg,
    borderRadius: raio.md,
    gap: espaco.xs,
  },
  situacaoRotulo: { fontSize: fonte.micro, color: cores.textoFraco },
  situacaoValor: { fontSize: 30, fontWeight: peso.pesado, color: cores.texto },
  situacaoApoio: { fontSize: fonte.micro, color: cores.textoFraco },

  semVenda: { fontSize: fonte.micro, lineHeight: 19, color: cores.textoFraco },
  cancelar: { gap: espaco.md, paddingTop: espaco.sm },
  erroAoCancelar: { fontSize: fonte.micro, color: cores.erro },

  beneficio: { flexDirection: 'row', gap: espaco.sm, alignItems: 'flex-start' },
  beneficioMarca: { fontSize: fonte.pequeno, color: cores.acento, fontWeight: peso.pesado },
  beneficioTexto: { flex: 1, fontSize: fonte.micro, lineHeight: 19, color: cores.texto },
}))
