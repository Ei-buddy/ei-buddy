import { useEffect, useState } from 'react'
import { Modal, Pressable, ScrollView, Text, View } from 'react-native'
import { carregarPlano, criarConta, type ContaContabil } from '@/lib/contabilidade-api'
import { lancarContaAPagar, lancarContaAReceber } from '@/lib/financeiro-api'
import { dataDoTexto, formatDate, hoje, mascaraData } from '@/lib/format'
import {
  MAXIMO_DE_VEZES,
  MINIMO_DE_VEZES,
  OPCOES_DE_REPETICAO,
  vezesDoTexto,
  type Frequencia,
} from '@/lib/recorrencia'
import { useSugestaoDeConta } from '@/lib/use-sugestao-de-conta'
import { centavosDoTexto } from '@/lib/valor'
import Botao from '@/components/ui/Botao'
import Campo from '@/components/ui/Campo'
import { SeletorCliente } from '@/components/SeletoresDoPdv'
import CampoFornecedor from '@/components/CampoFornecedor'
import { cores, espaco, fonte, peso, raio, vidro } from '@/theme/tokens'
import { criarEstilos } from '@/theme/estilos'

/**
 * Lancar conta a pagar ou a receber — RF-061, RF-064, o mesmo formulario do web.
 *
 * A pagar pede fornecedor e plano de conta (o DRE soma por ele); um nome de
 * conta que ainda nao existe vira conta de despesa nova. A receber aceita
 * cliente, opcional: recebivel avulso sem cliente e caminho normal.
 */
export default function NovoTituloModal({
  tipo,
  onSalvo,
  onFechar,
}: {
  tipo: 'pagar' | 'receber'
  onSalvo: (mensagem: string) => void
  onFechar: () => void
}) {
  const pagar = tipo === 'pagar'
  const [fornecedor, setFornecedor] = useState('')
  /** `null`: a pessoa ainda nao mexeu, e vale a sugestao do historico. */
  const [planoEscolhido, setPlano] = useState<string | null>(null)
  const [contas, setContas] = useState<ContaContabil[]>([])
  const [cliente, setCliente] = useState<{ id: string; nome: string } | null>(null)
  const [escolhendoCliente, setEscolhendoCliente] = useState(false)
  const [vencimento, setVencimento] = useState(formatDate(hoje()))
  const [valor, setValor] = useState('')
  const [descricao, setDescricao] = useState('')
  const [repete, setRepete] = useState<'' | Frequencia>('')
  const [vezes, setVezes] = useState('12')
  const [salvando, setSalvando] = useState(false)
  const [erro, setErro] = useState<string | null>(null)

  useEffect(() => {
    if (!pagar) return
    let cancelado = false
    void (async () => {
      const r = await carregarPlano()
      if (!cancelado && r.ok) {
        setContas(r.dados.accounts.filter((c) => c.type === 'cost' || c.type === 'expense'))
      }
    })()
    return () => {
      cancelado = true
    }
  }, [pagar])

  /* O historico do fornecedor sugere o plano (RF-084), como no web. */
  const sugestao = useSugestaoDeConta(fornecedor, pagar)
  const plano = planoEscolhido ?? sugestao?.name ?? ''
  const ocorrencias = vezesDoTexto(vezes)

  const centavos = centavosDoTexto(valor)
  const data = dataDoTexto(vencimento)

  function validar(): string | null {
    if (pagar && fornecedor.trim() === '') return 'Informe o fornecedor.'
    if (pagar && plano.trim() === '') return 'Escolha o plano de conta.'
    if (data === null) return 'Data de vencimento inválida.'
    if (centavos === null || centavos <= 0) return 'Informe um valor maior que zero.'
    if (descricao.trim() === '') return pagar ? 'Descreva o que é.' : 'Informe a que se refere.'
    if (pagar && repete !== '' && ocorrencias === null) {
      return `Repita de ${MINIMO_DE_VEZES} a ${MAXIMO_DE_VEZES} vezes.`
    }
    return null
  }

  async function contaPeloNome(nome: string): Promise<string | null> {
    const existente = contas.find((c) => c.name.toLowerCase() === nome.trim().toLowerCase())
    if (existente) return existente.id
    const criada = await criarConta({ name: nome.trim(), type: 'expense' })
    return criada.ok ? criada.dados.id : null
  }

  async function salvar() {
    const problema = validar()
    if (problema !== null || data === null || centavos === null) {
      setErro(problema)
      return
    }
    setErro(null)
    setSalvando(true)

    if (pagar) {
      const contaId = await contaPeloNome(plano)
      if (contaId === null) {
        setSalvando(false)
        setErro('Não foi possível gravar o plano de conta. Tente de novo.')
        return
      }
      const r = await lancarContaAPagar({
        supplier: fornecedor.trim(),
        description: descricao.trim(),
        amountCents: centavos,
        dueDate: data,
        accountId: contaId,
        ...(repete === '' || ocorrencias === null
          ? {}
          : { recurrence: { frequency: repete, occurrences: ocorrencias } }),
      })
      setSalvando(false)
      if (!r.ok) {
        setErro(r.message)
        return
      }
      onSalvo(
        r.dados.count > 1 ? `${r.dados.count} contas a pagar lançadas.` : 'Conta a pagar lançada.',
      )
      return
    }

    const r = await lancarContaAReceber({
      description: descricao.trim(),
      amountCents: centavos,
      dueDate: data,
      ...(cliente === null ? {} : { customerId: cliente.id }),
    })
    setSalvando(false)
    if (!r.ok) {
      setErro(r.message)
      return
    }
    onSalvo('Conta a receber lançada.')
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
              {pagar ? 'Nova conta a pagar' : 'Nova conta a receber'}
            </Text>

            {pagar ? (
              <>
                {/* Busca no cadastro de fornecedores — achado do QA: as
                    sugestoes "misturavam plano de conta e outras coisas". */}
                <CampoFornecedor valor={fornecedor} onChange={(nome) => setFornecedor(nome)} />

                <Campo
                  rotulo="Plano de conta"
                  valor={plano}
                  onChange={setPlano}
                  dica={
                    planoEscolhido === null && sugestao !== null
                      ? 'Como da última vez com este fornecedor.'
                      : 'Escolha uma das contas ou digite o nome de uma nova.'
                  }
                />
                <Chips
                  opcoes={contas
                    .map((c) => c.name)
                    .filter((n) => n.toLowerCase().includes(plano.trim().toLowerCase()))
                    .slice(0, 8)}
                  atual={plano}
                  onEscolher={setPlano}
                />
              </>
            ) : (
              <Pressable
                style={estilos.cliente}
                onPress={() => setEscolhendoCliente(true)}
                accessibilityRole="button"
              >
                <Text style={estilos.rotulo}>Cliente (opcional)</Text>
                <Text style={estilos.clienteNome}>{cliente?.nome ?? 'Escolher cliente'}</Text>
              </Pressable>
            )}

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
                  placeholder="0,00"
                />
              </View>
            </View>

            <Campo
              rotulo={pagar ? 'Descrição' : 'Referente a'}
              valor={descricao}
              onChange={setDescricao}
              placeholder={pagar ? 'Ex.: aluguel de outubro' : 'Ex.: conserto do freezer'}
            />

            {pagar ? (
              <>
                <Text style={estilos.rotulo}>Repete</Text>
                <View style={estilos.chips}>
                  {OPCOES_DE_REPETICAO.map((o) => (
                    <Pressable
                      key={o.valor}
                      onPress={() => setRepete(o.valor)}
                      style={[estilos.chip, repete === o.valor && estilos.chipAtivo]}
                      accessibilityRole="radio"
                      accessibilityState={{ checked: repete === o.valor }}
                    >
                      <Text
                        style={[estilos.chipTexto, repete === o.valor && estilos.chipTextoAtivo]}
                      >
                        {o.rotulo}
                      </Text>
                    </Pressable>
                  ))}
                </View>
                {repete !== '' ? (
                  <Campo
                    rotulo="Quantas vezes"
                    valor={vezes}
                    onChange={setVezes}
                    tipoTeclado="numeric"
                    dica={`Contando esta. Todas com o mesmo valor${repete === 'monthly' ? ' e o mesmo dia do mês' : ''}.`}
                  />
                ) : null}
              </>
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
                <Botao onPress={() => void salvar()} carregando={salvando} largura>
                  Lançar
                </Botao>
              </View>
            </View>
          </ScrollView>
        </View>
      </View>

      {escolhendoCliente ? (
        <SeletorCliente
          onEscolher={(c) => {
            setCliente({ id: c.id, nome: c.nome })
            setEscolhendoCliente(false)
          }}
          onFechar={() => setEscolhendoCliente(false)}
        />
      ) : null}
    </Modal>
  )
}

function Chips({
  opcoes,
  atual,
  onEscolher,
}: {
  opcoes: string[]
  atual?: string
  onEscolher: (v: string) => void
}) {
  if (opcoes.length === 0) return null
  return (
    <View style={estilos.chips}>
      {opcoes.map((o) => (
        <Pressable
          key={o}
          onPress={() => onEscolher(o)}
          style={[estilos.chip, atual === o && estilos.chipAtivo]}
          accessibilityRole="button"
        >
          <Text style={[estilos.chipTexto, atual === o && estilos.chipTextoAtivo]}>{o}</Text>
        </Pressable>
      ))}
    </View>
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
  rotulo: { fontSize: fonte.pequeno, fontWeight: peso.medio, color: cores.textoFraco },
  erro: { fontSize: fonte.pequeno, color: cores.erro },
  linha: { flexDirection: 'row', gap: espaco.md },
  flex: { flex: 1 },
  cliente: {
    gap: espaco.xs,
    padding: espaco.md,
    borderWidth: 1,
    borderColor: cores.borda,
    borderRadius: raio.sm,
    backgroundColor: cores.campo,
  },
  clienteNome: { fontSize: fonte.corpo, color: cores.texto },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: espaco.sm, marginTop: -espaco.xs },
  chip: {
    paddingHorizontal: espaco.md,
    paddingVertical: espaco.xs,
    borderWidth: 1,
    borderColor: cores.borda,
    borderRadius: raio.pill,
  },
  chipAtivo: { backgroundColor: cores.sucessoFundo, borderColor: cores.acento },
  chipTexto: { fontSize: fonte.micro, color: cores.textoFraco },
  chipTextoAtivo: { color: cores.acento, fontWeight: peso.forte },
}))
