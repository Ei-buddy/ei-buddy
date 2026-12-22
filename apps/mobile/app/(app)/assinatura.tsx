import { useFocusEffect } from 'expo-router'
import { useCallback, useState } from 'react'
import { ScrollView, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import Cabecalho from '@/components/Cabecalho'
import Sanfona from '@/components/ui/Sanfona'
import { Vazio } from '@/components/ui/Cartao'
import {
  carregarAssinatura,
  carregarFatura,
  carregarPlanos,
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
 * O que TODOS os planos incluem — o mesmo do site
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
 * A SITUACAO, os PLANOS e a FATURA em aberto vem do servidor
 * (`GET /assinatura`, `/assinatura/planos`, `/assinatura/fatura`); a tela nao
 * guarda preco nenhum. O plano da loja aparece marcado.
 *
 * Escolher o plano e pagar ficam no site: cobrar assinatura dentro do app na
 * App Store exige o sistema de pagamento da Apple, decisao de produto ainda
 * nao tomada. Por isso aqui nao ha botao de assinar nem Pix — so o que a
 * pessoa precisa saber (quanto, quando vence, em que situacao esta).
 */
export default function Assinatura() {
  const [situacao, setSituacao] = useState<SituacaoDaAssinatura | null>(null)
  const [pagina, setPagina] = useState<PaginaDePlanos | null>(null)
  const [fatura, setFatura] = useState<Fatura | null>(null)
  const [erro, setErro] = useState<string | null>(null)
  const [erroDaFatura, setErroDaFatura] = useState<string | null>(null)

  /* De novo a cada vez que a tela volta ao foco: a pessoa pode ter pago pelo
     site e voltado para o app. */
  useFocusEffect(
    useCallback(() => {
      let cancelado = false
      void (async () => {
        const [s, p, f] = await Promise.all([
          carregarAssinatura(),
          carregarPlanos(),
          carregarFatura(),
        ])
        if (cancelado) return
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
      })()
      return () => {
        cancelado = true
      }
    }, []),
  )

  const resumo = situacao === null ? null : resumoDaAssinatura(situacao)
  const plano = pagina === null ? null : planoDaLoja(pagina)
  const menorPreco =
    pagina === null || pagina.plans.length === 0
      ? null
      : Math.min(...pagina.plans.map((p) => p.monthlyPriceCents))
  const subtitulo =
    plano !== null
      ? `${plano.name} · ${reaisDeCentavos(plano.monthlyPriceCents)}/mês`
      : menorPreco !== null
        ? `a partir de ${reaisDeCentavos(menorPreco)}/mês`
        : 'planos e mensalidade'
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
            {plano === null ? 'A escolher' : reaisDeCentavos(plano.monthlyPriceCents)}
          </Text>
          <Text style={estilos.situacaoApoio}>
            {plano === null
              ? 'escolha o plano no site, em Assinatura'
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
                ? 'A primeira fatura aparece aqui quando o plano for escolhido.'
                : 'Tudo pago por enquanto.')
            }
          />
        )}

        {pagina !== null && pagina.plans.length > 0 && (
          <View style={estilos.planos} accessibilityLabel="Planos">
            <Text style={estilos.secao}>Planos</Text>
            {pagina.plans.map((p) => {
              const atual = plano?.code === p.code
              return (
                <View
                  key={p.code}
                  style={[estilos.plano, atual && estilos.planoAtual]}
                  accessibilityLabel={`${p.name}, ${reaisDeCentavos(p.monthlyPriceCents)} por mês${atual ? ', seu plano' : ''}`}
                >
                  <View style={estilos.planoTopo}>
                    <Text style={estilos.planoNome}>{p.name}</Text>
                    {atual && <Text style={estilos.planoMarca}>Seu plano</Text>}
                  </View>
                  <Text style={estilos.planoPreco}>
                    {reaisDeCentavos(p.monthlyPriceCents)}
                    <Text style={estilos.planoPeriodo}>/mês</Text>
                  </Text>
                  <Text style={estilos.situacaoApoio}>{p.description}</Text>
                </View>
              )
            })}
          </View>
        )}

        <View style={estilos.aviso}>
          <Text style={estilos.avisoTitulo}>Plano e pagamento pelo site</Text>
          <Text style={estilos.avisoTexto}>
            A escolha do plano e o pagamento da mensalidade são feitos no site. Cobrar assinatura
            dentro do app na App Store exige o sistema de pagamento da Apple — é uma decisão de
            produto que ainda não foi tomada.
          </Text>
        </View>

        <Sanfona titulo="O que todos os planos incluem" resumo="todos os módulos">
          {INCLUI.map((item) => (
            <View key={item} style={estilos.beneficio}>
              <Text style={estilos.beneficioMarca}>✓</Text>
              <Text style={estilos.beneficioTexto}>{item}</Text>
            </View>
          ))}
        </Sanfona>
      </ScrollView>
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

  secao: { fontSize: fonte.pequeno, fontWeight: peso.forte, color: cores.texto },
  planos: { gap: espaco.sm },
  plano: {
    ...vidro.peca,
    padding: espaco.lg,
    borderRadius: raio.md,
    gap: espaco.xs,
  },
  planoAtual: { borderWidth: 1, borderColor: cores.acento },
  planoTopo: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  planoNome: { fontSize: fonte.pequeno, fontWeight: peso.forte, color: cores.texto },
  planoMarca: { fontSize: fonte.micro, fontWeight: peso.forte, color: cores.acento },
  planoPreco: { fontSize: fonte.titulo, fontWeight: peso.pesado, color: cores.texto },
  planoPeriodo: { fontSize: fonte.micro, fontWeight: peso.normal, color: cores.textoFraco },

  aviso: {
    padding: espaco.lg,
    borderWidth: 1,
    borderColor: cores.atencao,
    borderRadius: raio.md,
    backgroundColor: cores.atencaoFundo,
    gap: espaco.xs,
  },
  avisoTitulo: { fontSize: fonte.pequeno, fontWeight: peso.forte, color: cores.atencao },
  avisoTexto: { fontSize: fonte.micro, lineHeight: 19, color: cores.textoFraco },

  beneficio: { flexDirection: 'row', gap: espaco.sm, alignItems: 'flex-start' },
  beneficioMarca: { fontSize: fonte.pequeno, color: cores.acento, fontWeight: peso.pesado },
  beneficioTexto: { flex: 1, fontSize: fonte.micro, lineHeight: 19, color: cores.texto },
}))
