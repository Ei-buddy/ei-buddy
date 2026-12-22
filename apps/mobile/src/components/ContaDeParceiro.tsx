import { useCallback, useEffect, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import Botao from '@/components/ui/Botao'
import Campo from '@/components/ui/Campo'
import { Cartao, Etiqueta } from '@/components/ui/Cartao'
import { formatDate, formatMoney } from '@/lib/format'
import {
  buscarMinhaCandidatura,
  reenviarCandidatura,
  TIPOS_DE_CHAVE,
  type MinhaCandidatura,
  type TotaisDoParceiro,
} from '@/lib/parceiro-api'
import { cores, espaco, fonte, peso, raio } from '@/theme/tokens'
import { criarEstilos } from '@/theme/estilos'

const SITUACAO = {
  pending: { rotulo: 'Em análise', tom: 'atencao' },
  active: { rotulo: 'Aprovada', tom: 'sucesso' },
  rejected: { rotulo: 'Não aprovada', tom: 'erro' },
} as const

/**
 * A conta de Parceiro de quem se candidatou — NR-279, o par do cartao do web:
 * situacao, cupom, reenvio da recusada e o que as indicacoes renderam. Quem
 * nunca se candidatou nao ve nada.
 */
export default function ContaDeParceiro() {
  const [dados, setDados] = useState<{
    candidatura: MinhaCandidatura
    comissao: TotaisDoParceiro | null
  } | null>(null)

  const carregar = useCallback(async () => {
    const r = await buscarMinhaCandidatura()
    if (r.ok && r.dados.application !== null) {
      setDados({ candidatura: r.dados.application, comissao: r.dados.commission })
    }
  }, [])

  useEffect(() => {
    void (async () => {
      await carregar()
    })()
  }, [carregar])

  if (dados === null) return null
  const { candidatura, comissao } = dados
  const situacao = SITUACAO[candidatura.status]

  return (
    <Cartao
      titulo="Conta de Parceiro"
      acao={<Etiqueta tom={situacao.tom}>{situacao.rotulo}</Etiqueta>}
    >
      {candidatura.couponCode !== null ? (
        <Text style={estilos.texto}>
          Seu cupom: <Text style={estilos.forte}>{candidatura.couponCode}</Text>
          {candidatura.status === 'active' ? '' : ' (vale depois da aprovação)'}
        </Text>
      ) : null}

      {candidatura.status === 'pending' ? (
        <Text style={estilos.apoio}>
          Recebemos a sua candidatura e avisamos por e-mail assim que houver resposta.
        </Text>
      ) : null}

      {candidatura.status === 'rejected' ? (
        <Reenvio candidatura={candidatura} aoReenviar={carregar} />
      ) : null}

      {candidatura.status === 'active' && comissao !== null ? (
        <>
          <View style={estilos.totais}>
            <Total rotulo="Lojas indicadas" valor={String(comissao.referredCount)} />
            <Total rotulo="A receber" valor={formatMoney(comissao.balanceCents / 100)} />
            <Total rotulo="Já recebido" valor={formatMoney(comissao.paidCents / 100)} />
          </View>
          <Text style={estilos.apoio}>
            Você ganha {String(comissao.commissionPercent).replace('.', ',')}% de cada mensalidade
            paga por quem usou o seu cupom, enquanto a loja continuar pagando. O pagamento vai para
            a chave PIX {candidatura.pixKey}.
            {comissao.lastPayoutAt !== null
              ? ` Último pagamento em ${formatDate(comissao.lastPayoutAt)}.`
              : ''}
          </Text>
        </>
      ) : null}
    </Cartao>
  )
}

function Total({ rotulo, valor }: { rotulo: string; valor: string }) {
  return (
    <View style={estilos.total}>
      <Text style={estilos.apoio}>{rotulo}</Text>
      <Text style={estilos.valor}>{valor}</Text>
    </View>
  )
}

function Reenvio({
  candidatura,
  aoReenviar,
}: {
  candidatura: MinhaCandidatura
  aoReenviar: () => Promise<void>
}) {
  const [tipo, setTipo] = useState(candidatura.pixKeyType)
  const [chave, setChave] = useState(candidatura.pixKey)
  const [mensagem, setMensagem] = useState(candidatura.message)
  const [erro, setErro] = useState<string | null>(null)
  const [enviando, setEnviando] = useState(false)

  async function enviar() {
    setErro(null)
    setEnviando(true)
    const r = await reenviarCandidatura({ pixKey: chave, pixKeyType: tipo, message: mensagem })
    setEnviando(false)
    if (r.ok) await aoReenviar()
    else setErro(r.erro)
  }

  return (
    <>
      <Text style={estilos.apoio}>
        {candidatura.reviewNote === null
          ? 'A candidatura não foi aprovada desta vez.'
          : `Motivo: ${candidatura.reviewNote}`}{' '}
        Você pode corrigir os dados e enviar de novo.
      </Text>
      <View style={estilos.chips}>
        {TIPOS_DE_CHAVE.map(([valor, rotulo]) => (
          <Pressable
            key={valor}
            onPress={() => setTipo(valor)}
            accessibilityRole="radio"
            accessibilityState={{ checked: tipo === valor }}
            accessibilityLabel={`Chave PIX do tipo ${rotulo}`}
            style={[estilos.chip, tipo === valor && estilos.chipAtivo]}
          >
            <Text style={[estilos.chipTexto, tipo === valor && estilos.chipTextoAtivo]}>
              {rotulo}
            </Text>
          </Pressable>
        ))}
      </View>
      <Campo rotulo="Chave PIX" valor={chave} onChange={setChave} autoCap="none" />
      <Campo rotulo="Por que quer ser Parceiro" valor={mensagem} onChange={setMensagem} />
      {erro !== null ? <Text style={estilos.erro}>{erro}</Text> : null}
      <Botao onPress={() => void enviar()} carregando={enviando} largura>
        Enviar de novo
      </Botao>
    </>
  )
}

const estilos = criarEstilos(() => ({
  texto: { fontSize: fonte.pequeno, color: cores.texto },
  forte: { fontWeight: peso.forte },
  apoio: { fontSize: fonte.micro, color: cores.textoFraco },
  erro: { fontSize: fonte.pequeno, color: cores.erro },
  totais: { flexDirection: 'row', flexWrap: 'wrap', gap: espaco.md },
  total: { minWidth: 92, gap: espaco.xs },
  valor: { fontSize: fonte.corpo, fontWeight: peso.forte, color: cores.texto },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: espaco.sm },
  chip: {
    paddingHorizontal: espaco.md,
    paddingVertical: espaco.sm,
    borderWidth: 1,
    borderColor: cores.borda,
    borderRadius: raio.pill,
  },
  chipAtivo: { backgroundColor: cores.sucessoFundo, borderColor: cores.acento },
  chipTexto: { fontSize: fonte.micro, color: cores.textoFraco },
  chipTextoAtivo: { color: cores.texto, fontWeight: peso.forte },
}))
