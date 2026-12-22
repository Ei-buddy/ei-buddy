import { useCallback, useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import Botao from '@/components/ui/Botao'
import Campo from '@/components/ui/Campo'
import { Cartao, Vazio } from '@/components/ui/Cartao'
import { formatDate, formatMoney } from '@/lib/format'
import { TIPOS_DE_CHAVE } from '@/lib/parceiro-api'
import { listarComissoes, registrarRepasse, type ComissaoDoParceiro } from '@/lib/plataforma-api'
import { centavosDoTexto } from '@/lib/valor'
import { cores, espaco, fonte, peso } from '@/theme/tokens'
import { criarEstilos } from '@/theme/estilos'

const ROTULO_DA_CHAVE = new Map(TIPOS_DE_CHAVE)

/**
 * A comissao de cada Parceiro — NR-279, o par do cartao do web. O Pix sai por
 * fora; aqui fica quanto se deve, a chave e o registro do que ja foi pago.
 */
export default function ComissoesDosParceiros() {
  const [parceiros, setParceiros] = useState<ComissaoDoParceiro[] | null>(null)
  const [erro, setErro] = useState<string | null>(null)
  const [repasse, setRepasse] = useState<{
    partnerId: string
    payoutId: string
    valor: string
  } | null>(null)
  const [salvando, setSalvando] = useState(false)

  const carregar = useCallback(async () => {
    const r = await listarComissoes()
    if (r.ok) {
      setErro(null)
      setParceiros(r.dados.partners)
    } else setErro(r.erro)
  }, [])

  useEffect(() => {
    void (async () => {
      await carregar()
    })()
  }, [carregar])

  const centavos = repasse === null ? null : centavosDoTexto(repasse.valor)

  async function registrar() {
    if (repasse === null || centavos === null || centavos <= 0) return
    setSalvando(true)
    const r = await registrarRepasse(repasse.partnerId, {
      payoutId: repasse.payoutId,
      amountCents: centavos,
    })
    setSalvando(false)
    if (!r.ok) {
      setErro(r.erro)
      return
    }
    setRepasse(null)
    await carregar()
  }

  if (parceiros === null) {
    return erro === null ? null : <Vazio titulo="Não deu para carregar" descricao={erro} />
  }

  return (
    <View style={estilos.tela}>
      <Text style={estilos.secao}>Comissões</Text>
      {erro !== null ? <Text style={estilos.erro}>{erro}</Text> : null}
      {parceiros.length === 0 ? (
        <Vazio
          titulo="Nenhum Parceiro ativo"
          descricao="Quando uma candidatura for aprovada, o Parceiro aparece aqui."
        />
      ) : (
        parceiros.map((p) => (
          <Cartao key={p.partnerId} titulo={p.companyName}>
            <Text style={estilos.apoio}>
              {p.couponCode === null ? '' : `Cupom ${p.couponCode} · `}
              {String(p.commissionPercent).replace('.', ',')}% · {p.referredCount}{' '}
              {p.referredCount === 1 ? 'indicação' : 'indicações'}
            </Text>
            <Text style={estilos.apoio}>
              PIX ({ROTULO_DA_CHAVE.get(p.pixKeyType)}): {p.pixKey}
            </Text>
            <Text style={estilos.valor}>
              A pagar: {formatMoney(p.balanceCents / 100)}
              {p.balanceCents < 0 ? ' (descontar do próximo)' : ''}
            </Text>
            <Text style={estilos.apoio}>
              Ganhou {formatMoney(p.earnedCents / 100)} · já pago {formatMoney(p.paidCents / 100)}
              {p.lastPayoutAt !== null ? `, o último em ${formatDate(p.lastPayoutAt)}` : ''}
            </Text>
            {repasse?.partnerId === p.partnerId ? (
              <>
                <Campo
                  rotulo="Valor pago (R$)"
                  valor={repasse.valor}
                  onChange={(v) => setRepasse({ ...repasse, valor: v })}
                  tipoTeclado="decimal-pad"
                />
                <View style={estilos.linha}>
                  <View style={estilos.flex}>
                    <Botao variante="secundario" onPress={() => setRepasse(null)} largura>
                      Voltar
                    </Botao>
                  </View>
                  <View style={estilos.flex}>
                    <Botao
                      onPress={() => void registrar()}
                      carregando={salvando}
                      desabilitado={centavos === null || centavos <= 0}
                      largura
                    >
                      Já fiz o Pix
                    </Botao>
                  </View>
                </View>
              </>
            ) : p.balanceCents > 0 ? (
              <Botao
                variante="secundario"
                onPress={() => {
                  setErro(null)
                  setRepasse({
                    partnerId: p.partnerId,
                    payoutId: crypto.randomUUID(),
                    valor: (p.balanceCents / 100).toFixed(2).replace('.', ','),
                  })
                }}
                largura
              >
                Registrar pagamento
              </Botao>
            ) : null}
          </Cartao>
        ))
      )}
    </View>
  )
}

const estilos = criarEstilos(() => ({
  tela: { gap: espaco.md },
  secao: { fontSize: fonte.corpo, fontWeight: peso.forte, color: cores.texto },
  apoio: { fontSize: fonte.micro, color: cores.textoFraco },
  valor: { fontSize: fonte.corpo, fontWeight: peso.forte, color: cores.texto },
  erro: { fontSize: fonte.pequeno, color: cores.erro },
  linha: { flexDirection: 'row', gap: espaco.sm },
  flex: { flex: 1 },
}))
