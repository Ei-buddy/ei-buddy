import { useEffect, useState } from 'react'
import { Modal, Pressable, ScrollView, Text, View } from 'react-native'
import {
  cancelarTitulo,
  corrigirTitulo,
  encerrarRecorrencia,
  type CorrecaoDeTitulo,
  type TipoDeTitulo,
  type Titulo,
} from '@/lib/financeiro-api'
import { carregarPlano, type ContaContabil } from '@/lib/contabilidade-api'
import { dataDoTexto, formatDate, mascaraData } from '@/lib/format'
import { resumoDoEncerramento } from '@/lib/recorrencia'
import { useSugestaoDeConta } from '@/lib/use-sugestao-de-conta'
import { centavosDoTexto } from '@/lib/valor'
import Botao from '@/components/ui/Botao'
import Campo from '@/components/ui/Campo'
import { cores, espaco, fonte, peso, raio, vidro } from '@/theme/tokens'
import { criarEstilos } from '@/theme/estilos'

/** O minimo do servidor para o motivo do cancelamento. */
const MOTIVO_MINIMO = 3

const paraTexto = (cents: number) => (cents / 100).toFixed(2).replace('.', ',')

/**
 * Corrigir ou cancelar um titulo lancado errado — NR-150. Par do
 * `CorrecaoTitulo` do web, com as mesmas regras.
 *
 * So aparece para titulo SEM baixa (e, no a receber, so o avulso): com
 * dinheiro registrado, o caminho e estornar antes. O servidor confere de novo.
 * Manda so o que MUDOU, para a trilha mostrar exatamente o que foi alterado.
 */
export default function CorrecaoTituloModal({
  tipo,
  modo,
  titulo,
  onFeito,
  onFechar,
}: {
  tipo: TipoDeTitulo
  /** `classificar`: so o plano de conta — vale em conta ja paga. */
  modo: 'corrigir' | 'cancelar' | 'classificar'
  titulo: Titulo
  onFeito: (mensagem: string) => void
  onFechar: () => void
}) {
  const pagar = tipo === 'pagar'
  const cancelar = modo === 'cancelar'

  const [fornecedor, setFornecedor] = useState(titulo.contraparte)
  const [descricao, setDescricao] = useState(titulo.descricao)
  const [valor, setValor] = useState(paraTexto(titulo.valorCents))
  const [vencimento, setVencimento] = useState(formatDate(titulo.vencimento))
  const [motivo, setMotivo] = useState('')
  const classificar = modo === 'classificar'
  /** `undefined`: a pessoa ainda nao mexeu. `null`: sem classificacao, de proposito. */
  const [planoEscolhido, setPlano] = useState<string | null | undefined>(undefined)
  const [aSerie, setASerie] = useState(false)
  /* So para classificar: na correcao, quem veio mudar a data classificaria sem ver. */
  const sugestao = useSugestaoDeConta(
    titulo.contraparte,
    pagar && classificar && titulo.accountId === null,
  )
  const plano =
    planoEscolhido === undefined ? (titulo.accountId ?? sugestao?.id ?? null) : planoEscolhido
  const [planos, setPlanos] = useState<ContaContabil[] | null>(null)

  /* O plano de conta na correcao — achado do QA, par do web. */
  useEffect(() => {
    if (!pagar || cancelar) return
    void carregarPlano().then((r) => setPlanos(r.ok ? r.dados.accounts : []))
  }, [pagar, cancelar])

  const [erro, setErro] = useState<string | null>(null)
  const [salvando, setSalvando] = useState(false)

  async function confirmar() {
    setErro(null)

    if (cancelar && aSerie && titulo.serie !== null) {
      setSalvando(true)
      const r = await encerrarRecorrencia(titulo.serie.recurrenceId)
      setSalvando(false)
      if (!r.ok) {
        setErro(r.message)
        return
      }
      onFeito(resumoDoEncerramento(r.dados))
      return
    }

    if (cancelar) {
      if (motivo.trim().length < MOTIVO_MINIMO) {
        setErro('Diga por que está cancelando.')
        return
      }
      setSalvando(true)
      const r = await cancelarTitulo(tipo, titulo.id, motivo.trim())
      setSalvando(false)
      if (!r.ok) {
        setErro(r.message)
        return
      }
      onFeito('Lançamento cancelado.')
      return
    }

    const planoMudou = pagar && plano !== titulo.accountId

    if (classificar) {
      if (!planoMudou) {
        onFechar()
        return
      }
      setSalvando(true)
      const r = await corrigirTitulo(tipo, titulo.id, { accountId: plano })
      setSalvando(false)
      if (!r.ok) {
        setErro(r.message)
        return
      }
      onFeito('Plano de conta atualizado.')
      return
    }

    const cents = centavosDoTexto(valor)
    const data = dataDoTexto(vencimento)
    if (cents === null || cents <= 0) {
      setErro('Informe um valor maior que zero.')
      return
    }
    if (pagar && fornecedor.trim().length < 2) {
      setErro('Informe o fornecedor.')
      return
    }
    if (descricao.trim().length < 2) {
      setErro('Descreva o lançamento.')
      return
    }
    if (data === null) {
      setErro('Informe o vencimento no formato DD/MM/AAAA.')
      return
    }

    const mudancas: CorrecaoDeTitulo = {}
    if (pagar && fornecedor.trim() !== titulo.contraparte) mudancas.supplier = fornecedor.trim()
    if (descricao.trim() !== titulo.descricao) mudancas.description = descricao.trim()
    if (cents !== titulo.valorCents) mudancas.amountCents = cents
    if (data !== titulo.vencimento) mudancas.dueDate = data
    if (planoMudou) mudancas.accountId = plano

    if (Object.keys(mudancas).length === 0) {
      onFechar()
      return
    }

    setSalvando(true)
    const r = await corrigirTitulo(tipo, titulo.id, mudancas)
    setSalvando(false)
    if (!r.ok) {
      setErro(r.message)
      return
    }
    onFeito('Lançamento corrigido.')
  }

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onFechar}>
      <View style={estilos.fundo}>
        <Pressable
          style={estilos.foraDaFolha}
          onPress={() => !salvando && onFechar()}
          accessibilityRole="button"
          accessibilityLabel="Fechar"
        />
        <View style={estilos.folha}>
          <ScrollView contentContainerStyle={estilos.conteudo} keyboardShouldPersistTaps="handled">
            <Text style={estilos.titulo}>
              {cancelar
                ? 'Cancelar lançamento'
                : classificar
                  ? 'Plano de conta'
                  : 'Corrigir lançamento'}
            </Text>

            {classificar ? (
              <Text style={estilos.apoio}>
                {titulo.contraparte} · {titulo.descricao}. A conta já tem pagamento, então só a
                classificação muda — ela decide onde a conta entra no DRE.
              </Text>
            ) : cancelar ? (
              <>
                {titulo.serie !== null ? (
                  <View style={estilos.planos}>
                    <Text style={estilos.apoio}>
                      Esta conta se repete ({titulo.serie.numero} de {titulo.serie.total}). O que
                      cancelar?
                    </Text>
                    <View style={estilos.chips}>
                      {[
                        { valor: false, rotulo: 'Só esta' },
                        { valor: true, rotulo: 'Todas as próximas' },
                      ].map((o) => (
                        <Pressable
                          key={o.rotulo}
                          onPress={() => setASerie(o.valor)}
                          style={[estilos.chip, aSerie === o.valor && estilos.chipAtivo]}
                          accessibilityRole="radio"
                          accessibilityState={{ selected: aSerie === o.valor }}
                        >
                          <Text
                            style={[
                              estilos.chipTexto,
                              aSerie === o.valor && estilos.chipTextoAtivo,
                            ]}
                          >
                            {o.rotulo}
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                  </View>
                ) : null}
                <Text style={estilos.apoio}>
                  {aSerie
                    ? 'Saem as que vencem de amanhã em diante e não têm pagamento. As pagas, as vencidas e a de hoje continuam.'
                    : `${titulo.contraparte} · ${titulo.descricao}. O lançamento sai das contas em aberto, mas continua no histórico com o motivo.`}
                </Text>
                {aSerie ? null : (
                  <Campo
                    rotulo="Motivo do cancelamento"
                    valor={motivo}
                    onChange={setMotivo}
                    placeholder="Ex.: lançado em dobro"
                  />
                )}
              </>
            ) : (
              <>
                {pagar ? (
                  <Campo rotulo="Fornecedor" valor={fornecedor} onChange={setFornecedor} />
                ) : null}

                <View style={estilos.linha}>
                  <View style={estilos.flex}>
                    <Campo
                      rotulo="Vencimento"
                      valor={vencimento}
                      onChange={(v) => setVencimento(mascaraData(v))}
                      tipoTeclado="numeric"
                      placeholder="DD/MM/AAAA"
                    />
                  </View>
                  <View style={estilos.flex}>
                    <Campo
                      rotulo="Valor (R$)"
                      valor={valor}
                      onChange={setValor}
                      tipoTeclado="decimal-pad"
                    />
                  </View>
                </View>

                <Campo
                  rotulo={pagar ? 'Descrição' : 'Referente a'}
                  valor={descricao}
                  onChange={setDescricao}
                />
              </>
            )}

            {pagar && !cancelar ? (
              <View style={estilos.planos}>
                <Text style={estilos.apoio}>
                  Plano de conta
                  {planoEscolhido === undefined && sugestao !== null
                    ? ' · como da última vez com este fornecedor'
                    : ''}
                </Text>
                <View style={estilos.chips}>
                  {[{ id: null, name: 'Sem classificação' }, ...(planos ?? [])].map((c) => (
                    <Pressable
                      key={c.id ?? 'nenhum'}
                      onPress={() => setPlano(c.id)}
                      style={[estilos.chip, plano === c.id && estilos.chipAtivo]}
                      accessibilityRole="radio"
                      accessibilityState={{ selected: plano === c.id }}
                    >
                      <Text style={[estilos.chipTexto, plano === c.id && estilos.chipTextoAtivo]}>
                        {c.name}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              </View>
            ) : null}

            {erro !== null ? (
              <Text style={estilos.erro} accessibilityRole="alert">
                {erro}
              </Text>
            ) : null}

            <View style={estilos.linha}>
              <View style={estilos.flex}>
                <Botao variante="secundario" onPress={onFechar} desabilitado={salvando} largura>
                  Voltar
                </Botao>
              </View>
              <View style={estilos.flex}>
                <Botao
                  variante={cancelar ? 'perigo' : 'primario'}
                  onPress={() => void confirmar()}
                  carregando={salvando}
                  largura
                >
                  {aSerie ? 'Encerrar' : cancelar ? 'Cancelar' : 'Salvar'}
                </Botao>
              </View>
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
    maxHeight: '92%',
    borderTopLeftRadius: raio.lg,
    borderTopRightRadius: raio.lg,
  },
  conteudo: { padding: espaco.lg, gap: espaco.md, paddingBottom: espaco.xxl },
  titulo: { fontSize: fonte.titulo, fontWeight: peso.pesado, color: cores.texto },
  apoio: { fontSize: fonte.pequeno, color: cores.textoFraco },
  erro: { fontSize: fonte.pequeno, color: cores.erro },
  planos: { gap: espaco.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: espaco.sm },
  chip: {
    ...vidro.peca,
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: espaco.md,
    borderRadius: raio.pill,
  },
  chipAtivo: { ...vidro.ativo },
  chipTexto: { fontSize: fonte.micro, color: cores.texto },
  chipTextoAtivo: { color: cores.textoSobreAtivo, fontWeight: peso.forte },
  linha: { flexDirection: 'row', gap: espaco.md },
  flex: { flex: 1 },
}))
