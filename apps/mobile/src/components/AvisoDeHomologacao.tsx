import { AVISO_DE_HOMOLOGACAO, type AmbienteFiscal } from '@na-regua/contracts'
import { Text, View } from 'react-native'
import { criarEstilos } from '@/theme/estilos'
import { cores, espaco, fonte, raio } from '@/theme/tokens'

/**
 * "Esta nota nao vale" — NR-264. O mesmo aviso do web.
 *
 * Em homologacao a SEFAZ autoriza, da chave e PDF, e o documento e so um
 * teste. Sem este aviso, a tela diria "NFC-e 12 emitida" e o lojista
 * entregaria ao cliente uma nota que nao existe para o fisco.
 */
export default function AvisoDeHomologacao({
  ambiente,
}: {
  ambiente: AmbienteFiscal | null | undefined
}) {
  if (ambiente !== 'homologacao') return null
  return (
    <View style={estilos.caixa}>
      <Text style={estilos.texto}>{AVISO_DE_HOMOLOGACAO}</Text>
    </View>
  )
}

const estilos = criarEstilos(() => ({
  caixa: {
    paddingVertical: espaco.sm,
    paddingHorizontal: espaco.md,
    borderRadius: raio.sm,
    backgroundColor: cores.atencaoFundo,
  },
  texto: { fontSize: fonte.micro, color: cores.atencao },
}))
