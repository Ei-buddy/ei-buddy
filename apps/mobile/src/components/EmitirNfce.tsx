import { useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import {
  emitirNfce,
  estadoDaNota,
  paraNfceEmitida,
  prontidaoFiscal,
  type NfceEmitida,
} from '@/lib/vendas-api'
import Botao from '@/components/ui/Botao'
import { criarEstilos } from '@/theme/estilos'
import { cores, espaco, fonte, peso } from '@/theme/tokens'

/**
 * Emitir a NFC-e de uma venda ja fechada — NR-265. O mesmo do web.
 *
 * So o PDV emitia, no instante em que a venda fechava. Quem saia dali, por falta
 * de certificado ou por uma recusa da SEFAZ, nao tinha mais onde pedir a nota.
 * Mostra a recusa com o motivo, e o botao de tentar de novo depois de corrigir.
 */
export default function EmitirNfce({
  vendaId,
  onEmitida,
}: {
  vendaId: string
  onEmitida: (nota: NfceEmitida) => void
}) {
  const [carregou, setCarregou] = useState(false)
  const [podeEmitir, setPodeEmitir] = useState(false)
  const [cancelada, setCancelada] = useState(false)
  const [recusa, setRecusa] = useState<string | null>(null)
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
      setRecusa(estado?.status === 'rejected' ? estado.rejection.message : null)
      setCancelada(estado?.status === 'cancelled')
      setPodeEmitir(fiscal.certificado === 'valido')
      setCarregou(true)
    })()
    return () => {
      cancelado = true
    }
    /* So a venda decide a consulta: `onEmitida` muda a cada render da lista. */
  }, [vendaId])

  async function emitir() {
    setEmitindo(true)
    setErro(null)
    const r = await emitirNfce(vendaId)
    setEmitindo(false)
    if (!r.ok) {
      setRecusa(null)
      setErro(r.erro)
      return
    }
    onEmitida(r.nota)
  }

  if (!carregou) return null

  return (
    <View style={estilos.bloco}>
      <Text style={estilos.titulo}>NFC-e — produtos</Text>
      <Text style={recusa === null ? estilos.apoio : estilos.erro}>
        {cancelada
          ? 'NFC-e cancelada. A venda não emite uma segunda.'
          : recusa === null
            ? podeEmitir
              ? 'Ainda não emitida para esta venda.'
              : 'Para emitir, cadastre um certificado digital A1 válido pelo computador, em Empresa.'
            : `Recusada: ${recusa}`}
      </Text>
      {podeEmitir && !cancelada ? (
        <Botao onPress={() => void emitir()} carregando={emitindo} largura>
          {emitindo
            ? 'Emitindo...'
            : recusa !== null || erro !== null
              ? 'Tentar de novo'
              : 'Emitir NFC-e'}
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
