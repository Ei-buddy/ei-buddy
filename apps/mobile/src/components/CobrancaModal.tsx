import { useRouter } from 'expo-router'
import { useEffect, useState } from 'react'
import { Linking, Modal, Pressable, ScrollView, Text, View } from 'react-native'
import {
  cobradoHoje,
  conversaComACobranca,
  descreverUltimaCobranca,
  prepararCobranca,
  type RascunhoDaCobranca,
  registrarCobranca,
} from '@/lib/cobranca-api'
import { formatMoney } from '@/lib/format'
import { trackUsage } from '@/lib/usage-events'
import Botao from '@/components/ui/Botao'
import { Vazio } from '@/components/ui/Cartao'
import { cores, espaco, fonte, peso, raio, vidro } from '@/theme/tokens'
import { criarEstilos } from '@/theme/estilos'

/**
 * Cobrar pelo WhatsApp da loja — US-033, RF-069. O mesmo do web.
 *
 * A mensagem aparece ANTES de abrir a conversa: e o nome da loja que vai nela.
 * O registro sai junto com a abertura, porque o sistema nao ve o "enviar" do
 * WhatsApp — e quem abriu a conversa com a cobranca pronta cobrou.
 */
export default function CobrancaModal({
  clienteId,
  clienteNome,
  tituloId,
  naFicha = false,
  onCobrado,
  onFechar,
}: {
  clienteId: string
  clienteNome: string
  /** Sem ele, cobra tudo o que o cliente tem em aberto. */
  tituloId?: string
  /** Aberto de dentro da ficha: nao oferece ir para onde ja se esta. */
  naFicha?: boolean
  /** A tela recarrega: a data da ultima cobranca mora no titulo. */
  onCobrado: (mensagem: string) => void
  onFechar: () => void
}) {
  const router = useRouter()
  const [rascunho, setRascunho] = useState<RascunhoDaCobranca | null>(null)
  const [erro, setErro] = useState<string | null>(null)
  const [abrindo, setAbrindo] = useState(false)

  /* O modal so existe aberto: montar e comecar a cobranca — NR-414. */
  useEffect(() => trackUsage('charge_started'), [])

  useEffect(() => {
    let cancelado = false
    void (async () => {
      const r = await prepararCobranca(clienteId, tituloId)
      if (cancelado) return
      if (r.ok) setRascunho(r.dados)
      else setErro(r.message)
    })()
    return () => {
      cancelado = true
    }
  }, [clienteId, tituloId])

  async function cobrar() {
    if (rascunho === null) return
    const conversa = conversaComACobranca(rascunho)
    if (conversa === null) {
      setErro('O telefone deste cliente está incompleto. Corrija no cadastro.')
      return
    }

    setAbrindo(true)
    setErro(null)

    /* A janela pode estar aberta ha tempo: outra tela registrou que o cliente nao
       quer mensagem, ou recebeu parte da divida — TRI-037. */
    const atual = await prepararCobranca(clienteId, tituloId)
    if (!atual.ok) {
      setAbrindo(false)
      if (atual.status >= 400 && atual.status < 500) setRascunho(null)
      setErro(atual.message)
      return
    }
    if (atual.dados.text !== rascunho.text || atual.dados.phone !== rascunho.phone) {
      setAbrindo(false)
      setRascunho(atual.dados)
      setErro('A cobrança mudou desde que você abriu esta janela. Confira e abra o WhatsApp.')
      return
    }

    try {
      await Linking.openURL(conversa)
    } catch {
      setAbrindo(false)
      setErro('Não deu para abrir o WhatsApp neste aparelho.')
      return
    }
    const r = await registrarCobranca(clienteId, rascunho.receivableIds)
    setAbrindo(false)

    if (!r.ok) {
      setErro(`A conversa abriu, mas a cobrança não ficou registrada: ${r.message}`)
      return
    }
    onCobrado(`Cobrança de ${clienteNome} registrada.`)
  }

  const ultima = rascunho === null ? null : descreverUltimaCobranca(rascunho)

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onFechar}>
      <View style={estilos.fundo}>
        <Pressable
          style={estilos.foraDaFolha}
          onPress={() => !abrindo && onFechar()}
          accessibilityRole="button"
          accessibilityLabel="Fechar"
        />

        <View style={estilos.folha}>
          <View style={estilos.alcaWrap}>
            <View style={estilos.alca} />
          </View>

          <ScrollView contentContainerStyle={estilos.conteudo}>
            <Text style={estilos.titulo}>Cobrar {clienteNome}</Text>

            {rascunho !== null ? (
              <>
                <View style={estilos.saldo}>
                  <Text style={estilos.apoio}>Em aberto</Text>
                  <Text style={estilos.saldoValor}>{formatMoney(rascunho.totalCents / 100)}</Text>
                </View>
                {ultima !== null ? (
                  <Text
                    style={cobradoHoje(rascunho.lastChargedAt) ? estilos.repetida : estilos.apoio}
                  >
                    {ultima}.
                  </Text>
                ) : null}
                <Text style={estilos.mensagem}>{rascunho.text}</Text>
              </>
            ) : erro === null ? (
              <Vazio titulo="Carregando" descricao="Montando a mensagem." />
            ) : null}

            {erro !== null ? (
              <Text style={estilos.erro} accessibilityRole="alert">
                {erro}
              </Text>
            ) : null}

            <View style={estilos.acoes}>
              <Botao variante="secundario" onPress={onFechar} desabilitado={abrindo} largura>
                Fechar
              </Botao>
              {rascunho !== null ? (
                <Botao onPress={() => void cobrar()} carregando={abrindo} largura>
                  Abrir WhatsApp
                </Botao>
              ) : erro !== null && !naFicha ? (
                /* Telefone e aceite se resolvem na ficha: o erro leva ate la. */
                <Botao
                  onPress={() => {
                    onFechar()
                    router.push({ pathname: '/cliente', params: { id: clienteId } })
                  }}
                  largura
                >
                  Ver cliente
                </Botao>
              ) : null}
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  )
}

const estilos = criarEstilos(() => ({
  fundo: { flex: 1, justifyContent: 'flex-end', backgroundColor: cores.veu },
  foraDaFolha: { flex: 1 },
  folha: {
    ...vidro.painel,
    borderTopWidth: 1,
    borderTopColor: cores.borda,
    maxHeight: '88%',
    borderTopLeftRadius: raio.lg,
    borderTopRightRadius: raio.lg,
  },
  alcaWrap: { alignItems: 'center', paddingTop: espaco.sm },
  alca: { width: 40, height: 4, borderRadius: 2, backgroundColor: cores.borda },
  conteudo: { padding: espaco.lg, gap: espaco.md, paddingBottom: espaco.xxl },
  titulo: { fontSize: fonte.titulo, fontWeight: peso.pesado, color: cores.texto },
  saldo: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' },
  saldoValor: { fontSize: fonte.corpo, fontWeight: peso.pesado, color: cores.texto },
  apoio: { fontSize: fonte.micro, color: cores.textoFraco },
  repetida: { fontSize: fonte.pequeno, color: cores.atencao },
  mensagem: {
    ...vidro.peca,
    padding: espaco.md,
    borderRadius: raio.md,
    color: cores.texto,
    fontSize: fonte.pequeno,
    lineHeight: 21,
  },
  erro: {
    padding: espaco.md,
    borderRadius: raio.md,
    borderWidth: 1,
    borderColor: cores.erro,
    color: cores.erro,
    fontSize: fonte.micro,
    lineHeight: 19,
  },
  acoes: { flexDirection: 'row', gap: espaco.sm, marginTop: espaco.sm },
}))
