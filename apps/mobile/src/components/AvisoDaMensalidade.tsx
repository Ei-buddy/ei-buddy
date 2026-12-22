import { useRouter } from 'expo-router'
import { Pressable, Text } from 'react-native'
import { textoDoAviso, type SituacaoDaAssinatura } from '@/lib/assinatura-api'
import { cores, espaco, fonte, peso, raio } from '@/theme/tokens'
import { criarEstilos } from '@/theme/estilos'

/**
 * O aviso da mensalidade na tela principal — RF-111, RF-116, NR-262.
 *
 * O mesmo da faixa da web: teste acabando, fatura chegando, atraso e bloqueio.
 * O toque leva a tela de Assinatura, e nao a um pagamento: escolher o plano e
 * pagar ficam no site (ver a propria tela).
 */
export default function AvisoDaMensalidade({
  situacao,
}: {
  situacao: SituacaoDaAssinatura | null
}) {
  const router = useRouter()
  const aviso = situacao === null ? null : textoDoAviso(situacao)
  if (aviso === null) return null

  return (
    <Pressable
      onPress={() => router.push('/assinatura')}
      style={[estilos.aviso, aviso.urgente && estilos.urgente]}
      accessibilityRole="button"
      accessibilityLabel={`${aviso.titulo}. ${aviso.detalhe} Abrir Assinatura.`}
    >
      <Text style={[estilos.titulo, aviso.urgente && estilos.tituloUrgente]}>{aviso.titulo}</Text>
      <Text style={estilos.detalhe}>{aviso.detalhe}</Text>
      <Text style={[estilos.acao, aviso.urgente && estilos.tituloUrgente]}>Ver assinatura ›</Text>
    </Pressable>
  )
}

const estilos = criarEstilos(() => ({
  aviso: {
    padding: espaco.lg,
    borderWidth: 1,
    borderColor: cores.atencao,
    borderRadius: raio.md,
    backgroundColor: cores.atencaoFundo,
    gap: espaco.xs,
  },
  urgente: { borderColor: cores.erro, backgroundColor: cores.erroFundo },
  titulo: { fontSize: fonte.pequeno, fontWeight: peso.forte, color: cores.atencao },
  tituloUrgente: { color: cores.erro },
  detalhe: { fontSize: fonte.micro, lineHeight: 19, color: cores.texto },
  acao: { fontSize: fonte.micro, fontWeight: peso.forte, color: cores.atencao },
}))
