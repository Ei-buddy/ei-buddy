import { useEffect, useState } from 'react'
import { Linking, Pressable, ScrollView, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import Cabecalho from '@/components/Cabecalho'
import ConfirmarModal from '@/components/ConfirmarModal'
import LegalAcceptanceNotice from '@/components/LegalAcceptanceNotice'
import Botao from '@/components/ui/Botao'
import {
  buscarVersoesLegais,
  CAMINHO_DO_DOCUMENTO,
  DOCUMENTOS,
  type PendenciaLegal,
  ROTULO_DO_DOCUMENTO,
  type TipoDeDocumento,
} from '@/lib/legal-api'
import { listarChamados, pedidoDeEncerramento, pedirEncerramento } from '@/lib/suporte-api'
import { WEB_URL } from '@/lib/web-url'
import { cores, espaco, fonte, peso, raio, vidro } from '@/theme/tokens'
import { criarEstilos } from '@/theme/estilos'

/**
 * Privacidade e Termos — RF-01, RF-03, RF-05.
 *
 * ## Por que abre no navegador em vez de mostrar o texto aqui
 *
 * O texto e o mesmo do site, e ter uma copia dentro do aplicativo criaria um
 * jeito de a pessoa ler uma versao que nao esta mais em vigor — um aparelho
 * que nao atualizou o app mostraria a clausula antiga e registraria aceite
 * dela. Com uma fonte so, o que se le e sempre o que esta publicado, e o
 * aceite aponta para a versao certa.
 */

export default function PrivacidadeETermos() {
  const [versoes, setVersoes] = useState<Record<string, string>>({})
  /* Nulo enquanto o servidor nao respondeu: sem resposta, nao da para dizer "Aceito". */
  const [pendentes, setPendentes] = useState<PendenciaLegal[] | null>(null)

  useEffect(() => {
    void (async () => {
      const r = await buscarVersoesLegais()
      if (r.ok) setVersoes(r.dados.versoes)
    })()
  }, [])

  const abrir = (tipo: TipoDeDocumento) =>
    void Linking.openURL(`${WEB_URL}${CAMINHO_DO_DOCUMENTO[tipo]}`)

  const situacaoDe = (tipo: TipoDeDocumento): string =>
    [
      versoes[tipo] === undefined ? null : `Versão ${versoes[tipo]}`,
      pendentes === null
        ? null
        : pendentes.some((p) => p.type === tipo)
          ? 'Aceite pendente'
          : 'Aceito',
    ]
      .filter((parte) => parte !== null)
      .join(' · ') || ' '

  return (
    <SafeAreaView style={estilos.tela} edges={['top']}>
      <Cabecalho titulo="Privacidade e Termos" subtitulo="Documentos em vigor e seus direitos" />

      <ScrollView contentContainerStyle={estilos.conteudo}>
        <LegalAcceptanceNotice onPending={setPendentes} />

        <View style={estilos.cartao}>
          <Text style={estilos.secao}>Documentos em vigor</Text>

          {DOCUMENTOS.map((tipo) => (
            <Pressable key={tipo} style={estilos.item} onPress={() => abrir(tipo)}>
              <Text style={estilos.documento}>{ROTULO_DO_DOCUMENTO[tipo]}</Text>
              <Text style={estilos.meta}>{situacaoDe(tipo)}</Text>
            </Pressable>
          ))}

          <Pressable
            style={estilos.item}
            onPress={() => void Linking.openURL(`${WEB_URL}/politica-de-cookies`)}
          >
            <Text style={estilos.documento}>Política de Cookies</Text>
            <Text style={estilos.meta}>Inventário gerado do código</Text>
          </Pressable>
        </View>

        <View style={estilos.cartao}>
          <Text style={estilos.secao}>Seus direitos (LGPD art. 18)</Text>
          <Text style={estilos.texto}>
            Você pode pedir acesso, correção, portabilidade e exclusão dos seus dados, além de
            revogar consentimentos. A exportação completa está em Empresa; pedidos de exclusão e
            revogação passam pelo Suporte.
          </Text>
          {/* O contato do encarregado ainda nao existe (DEC-016/QST-004). Dizer
              isso em voz alta e melhor que inventar um e-mail que nao responde. */}
          <Text style={estilos.pendenteNota}>
            Pendente: o contato do encarregado (DPO) será publicado aqui e na Política de
            Privacidade assim que a revisão jurídica for concluída.
          </Text>
        </View>

        <EncerrarConta />
      </ScrollView>
    </SafeAreaView>
  )
}

/**
 * Pedir o encerramento da conta — NR-288.
 *
 * A Apple e a Google exigem que o pedido possa ser feito DENTRO do app. E um
 * pedido, e nao um botao que apaga: a loja tem documento fiscal que a lei manda
 * guardar, e apagar por engano nao tem volta.
 */
function EncerrarConta() {
  const [protocolo, setProtocolo] = useState<string | null>(null)
  const [confirmando, setConfirmando] = useState(false)
  const [enviando, setEnviando] = useState(false)
  const [erro, setErro] = useState<string | null>(null)

  useEffect(() => {
    void (async () => {
      const r = await listarChamados()
      if (r.ok) setProtocolo(pedidoDeEncerramento(r.dados.chamados)?.protocolo ?? null)
    })()
  }, [])

  async function pedir() {
    setErro(null)
    setEnviando(true)
    const r = await pedirEncerramento()
    setEnviando(false)
    setConfirmando(false)
    if (r.ok) setProtocolo(r.dados.protocolo)
    else setErro(r.message)
  }

  return (
    <View style={estilos.cartao}>
      <Text style={estilos.secao}>Encerrar a conta</Text>
      {protocolo !== null ? (
        <Text style={estilos.texto} accessibilityLiveRegion="polite">
          Pedido de encerramento registrado, protocolo {protocolo}. A equipe confirma com você em
          Suporte antes de apagar.
        </Text>
      ) : (
        <>
          <Text style={estilos.texto}>
            Encerrar apaga o seu acesso e os dados da loja. As notas fiscais ficam por cinco anos,
            por obrigação legal. Antes, baixe a sua cópia em Empresa, em &quot;Seus dados&quot;.
          </Text>
          {erro !== null ? (
            <Text style={estilos.texto} accessibilityRole="alert">
              {erro}
            </Text>
          ) : null}
          <Botao variante="secundario" onPress={() => setConfirmando(true)} largura>
            Pedir o encerramento
          </Botao>
        </>
      )}
      {confirmando ? (
        <ConfirmarModal
          titulo="Encerrar a conta da loja?"
          mensagem="A equipe confirma com você antes de apagar. Depois de concluído, não há como recuperar."
          rotuloConfirmar="Pedir"
          perigo
          processando={enviando}
          onConfirmar={() => void pedir()}
          onFechar={() => setConfirmando(false)}
        />
      ) : null}
    </View>
  )
}

const estilos = criarEstilos(() => ({
  tela: { flex: 1, backgroundColor: cores.fundo },
  conteudo: { padding: espaco.lg, gap: espaco.md, paddingBottom: espaco.xxl },

  erro: { fontSize: fonte.corpo, color: cores.erro },

  cartao: {
    ...vidro.peca,
    gap: espaco.sm,
    padding: espaco.lg,
    borderRadius: raio.lg,
  },
  secao: { fontSize: fonte.medio, fontWeight: peso.forte, color: cores.texto },

  item: {
    paddingVertical: espaco.sm,
    borderBottomWidth: 1,
    borderBottomColor: cores.borda,
    gap: 2,
  },
  documento: { fontSize: fonte.medio, fontWeight: peso.forte, color: cores.acento },
  meta: { fontSize: fonte.corpo, color: cores.textoFraco },

  texto: { fontSize: fonte.corpo, color: cores.textoFraco, lineHeight: 20 },
  pendenteNota: {
    marginTop: espaco.xs,
    padding: espaco.sm,
    borderRadius: raio.md,
    borderLeftWidth: 3,
    borderLeftColor: cores.atencao,
    backgroundColor: cores.fundo,
    fontSize: fonte.corpo,
    color: cores.textoFraco,
    lineHeight: 20,
  },
}))
