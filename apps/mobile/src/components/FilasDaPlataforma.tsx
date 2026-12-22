import { useCallback, useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import ConfirmarModal from '@/components/ConfirmarModal'
import Botao from '@/components/ui/Botao'
import { Cartao, Etiqueta, Vazio } from '@/components/ui/Cartao'
import { formatDateTime } from '@/lib/format'
import {
  carregarFilas,
  type FilaDoSistema,
  type PedidoQueFalhou,
  resolverPedidos,
  resumoDaAcao,
} from '@/lib/plataforma-api'
import { cores, espaco, fonte, peso } from '@/theme/tokens'
import { criarEstilos } from '@/theme/estilos'
import { quantos } from '@/lib/plural'

/** O trabalho em segundo plano que falhou — RNF-062, NR-275, o par da tela do web. */
export default function FilasDaPlataforma() {
  const [dados, setDados] = useState<{
    queues: FilaDoSistema[]
    failed: PedidoQueFalhou[]
  } | null>(null)
  const [erro, setErro] = useState<string | null>(null)
  const [aviso, setAviso] = useState<string | null>(null)
  const [agindo, setAgindo] = useState(false)
  const [descartando, setDescartando] = useState<PedidoQueFalhou | null>(null)

  const carregar = useCallback(async () => {
    const r = await carregarFilas()
    if (r.ok) {
      setErro(null)
      setDados(r.dados)
    } else setErro(r.erro)
  }, [])

  useEffect(() => {
    void (async () => {
      await carregar()
    })()
  }, [carregar])

  async function agir(action: 'retry' | 'discard', pedidos: readonly PedidoQueFalhou[]) {
    setAgindo(true)
    const r = await resolverPedidos(action, pedidos)
    setAgindo(false)
    setDescartando(null)
    setAviso(r.ok ? resumoDaAcao(action, r.dados) : r.erro)
    await carregar()
  }

  if (erro !== null) return <Vazio titulo="Não deu para ler as filas" descricao={erro} />
  if (dados === null) return <Vazio titulo="Carregando" />

  return (
    <View style={estilos.tela}>
      {aviso !== null ? (
        <Text style={estilos.aviso} accessibilityRole="alert">
          {aviso}
        </Text>
      ) : null}

      {dados.failed.length === 0 ? (
        <Vazio titulo="Nada parado" descricao="Nenhum pedido falhou de vez." />
      ) : (
        <>
          {dados.failed.length > 1 ? (
            <Botao onPress={() => void agir('retry', dados.failed)} carregando={agindo} largura>
              Tentar todas de novo
            </Botao>
          ) : null}
          {dados.failed.map((j) => (
            <Cartao key={`${j.queue}/${j.id}`}>
              <Text style={estilos.nome}>
                {j.queueLabel}
                {j.companyName !== null ? ` · ${j.companyName}` : ''}
              </Text>
              <Text style={estilos.apoio}>
                {j.failedAt === null ? '' : `${formatDateTime(j.failedAt)} · `}
                {j.attempts} {j.attempts === 1 ? 'tentativa' : 'tentativas'}
              </Text>
              <Text style={estilos.motivo}>{j.reason}</Text>
              <View style={estilos.acoes}>
                <View style={estilos.flex}>
                  <Botao
                    variante="secundario"
                    onPress={() => setDescartando(j)}
                    desabilitado={agindo}
                    largura
                  >
                    Descartar
                  </Botao>
                </View>
                <View style={estilos.flex}>
                  <Botao onPress={() => void agir('retry', [j])} desabilitado={agindo} largura>
                    Tentar de novo
                  </Botao>
                </View>
              </View>
            </Cartao>
          ))}
        </>
      )}

      <Cartao titulo="Agora nas filas">
        {dados.queues.map((q) => (
          <View key={q.name} style={estilos.linha}>
            <View style={estilos.flex}>
              <Text style={estilos.nome}>{q.label}</Text>
              <Text style={estilos.apoio}>
                {q.waiting} esperando · {q.active} em andamento · {quantos(q.delayed, 'agendado')}
              </Text>
            </View>
            <Etiqueta tom={q.failed > 0 ? 'erro' : 'sucesso'}>
              {q.failed > 0 ? `${q.failed} com falha` : 'Em dia'}
            </Etiqueta>
          </View>
        ))}
      </Cartao>

      {descartando !== null ? (
        <ConfirmarModal
          titulo="Descartar o pedido?"
          mensagem="Ele sai da lista e não será tentado de novo. Uma nota que não saiu pode ser pedida outra vez na venda."
          rotuloConfirmar="Descartar"
          perigo
          processando={agindo}
          onConfirmar={() => void agir('discard', [descartando])}
          onFechar={() => setDescartando(null)}
        />
      ) : null}
    </View>
  )
}

const estilos = criarEstilos(() => ({
  tela: { gap: espaco.md },
  flex: { flex: 1 },
  linha: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: espaco.md,
    paddingVertical: espaco.sm,
  },
  nome: { fontSize: fonte.pequeno, fontWeight: peso.forte, color: cores.texto },
  apoio: { fontSize: fonte.micro, color: cores.textoFraco },
  motivo: { fontSize: fonte.pequeno, color: cores.texto, marginTop: espaco.xs },
  acoes: { flexDirection: 'row', gap: espaco.sm, marginTop: espaco.sm },
  aviso: { fontSize: fonte.pequeno, color: cores.texto },
}))
