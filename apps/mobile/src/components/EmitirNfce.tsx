import { useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import {
  describeNfce,
  emitirNfce,
  estadoDaNota,
  paraNfceEmitida,
  prontidaoFiscal,
  type NfceEmitida,
  type NfceView,
} from '@/lib/vendas-api'
import Botao from '@/components/ui/Botao'
import { Etiqueta } from '@/components/ui/Cartao'
import { criarEstilos } from '@/theme/estilos'
import { cores, espaco, fonte, peso } from '@/theme/tokens'

/**
 * Emitir a NFC-e de uma venda ja fechada — NR-265. O mesmo do web.
 *
 * So o PDV emitia, no instante em que a venda fechava. Quem saia dali, por falta
 * de certificado ou por uma recusa da SEFAZ, nao tinha mais onde pedir a nota.
 * Mostra a nota pedida e sem resposta (TRI-024) e a recusa com o motivo, com o botao de
 * tentar de novo depois de corrigir. Em venda estornada so mostra.
 */
export default function EmitirNfce({
  vendaId,
  isSaleReversed,
  onEmitida,
  onBaixarXml,
}: {
  vendaId: string
  isSaleReversed: boolean
  onEmitida: (nota: NfceEmitida) => void
  /** O XML da nota cancelada, para o contador — TRI-041. */
  onBaixarXml: () => void
}) {
  const [view, setView] = useState<NfceView | null>(null)
  const [podeEmitir, setPodeEmitir] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const [emitindo, setEmitindo] = useState(false)

  useEffect(() => {
    let cancelado = false
    void (async () => {
      const [estado, fiscal] = await Promise.all([estadoDaNota(vendaId), prontidaoFiscal()])
      if (cancelado) return
      if (estado?.status === 'authorized' || estado?.status === 'contingency') {
        /* Saiu entre a lista carregar e esta consulta. */
        onEmitida(paraNfceEmitida(estado))
        return
      }
      setView(describeNfce(estado, isSaleReversed))
      setPodeEmitir(fiscal.certificado === 'valido')
    })()
    return () => {
      cancelado = true
    }
    /* So a venda decide a consulta: `onEmitida` muda a cada render da lista. */
  }, [vendaId, isSaleReversed])

  async function emitir() {
    setEmitindo(true)
    setErro(null)
    const r = await emitirNfce(vendaId)
    setEmitindo(false)
    if (r.ok) {
      onEmitida(r.nota)
      return
    }
    if (r.isPending !== true) {
      setView(describeNfce({ status: 'pending' }, isSaleReversed))
      setErro(r.erro)
      return
    }

    const estado = await estadoDaNota(vendaId)
    if (estado?.status === 'authorized' || estado?.status === 'contingency') {
      onEmitida(paraNfceEmitida(estado))
      return
    }
    setView(describeNfce(estado, isSaleReversed))
  }

  if (view === null) return null

  const isRefused = view.badge?.tone === 'danger'

  return (
    <View style={estilos.bloco}>
      <Text style={estilos.titulo}>NFC-e — produtos</Text>
      {view.badge !== null ? (
        <Etiqueta tom={isRefused ? 'erro' : 'atencao'}>{view.badge.label}</Etiqueta>
      ) : null}
      <Text style={isRefused ? estilos.erro : estilos.apoio}>{view.text}</Text>
      {view.action !== null && !podeEmitir ? (
        <Text style={estilos.apoio}>
          Para emitir, cadastre um certificado digital A1 válido pelo computador, em Empresa.
        </Text>
      ) : null}
      {podeEmitir && view.action !== null ? (
        <Botao onPress={() => void emitir()} carregando={emitindo} largura>
          {emitindo ? 'Emitindo...' : erro !== null ? 'Tentar de novo' : view.action}
        </Botao>
      ) : null}
      {view.hasXml === true ? (
        <Botao variante="secundario" onPress={onBaixarXml} largura>
          XML da nota
        </Botao>
      ) : null}
      {erro !== null ? <Text style={estilos.erro}>{erro}</Text> : null}
    </View>
  )
}

const estilos = criarEstilos(() => ({
  bloco: { gap: espaco.sm, marginTop: espaco.md },
  titulo: { fontSize: fonte.pequeno, fontWeight: peso.forte, color: cores.texto },
  apoio: { fontSize: fonte.micro, color: cores.textoFraco },
  erro: { fontSize: fonte.micro, color: cores.erro },
}))
