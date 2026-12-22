import { useCallback, useEffect, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import Botao from '@/components/ui/Botao'
import { Vazio } from '@/components/ui/Cartao'
import {
  listarPessoasDaPlataforma,
  listarTrilhaDaPlataforma,
  ROTULO_ACAO,
  ROTULO_CANAL,
  ROTULO_ENTIDADE,
  type PessoaDaPlataforma,
  type RegistroDaPlataforma,
} from '@/lib/auditoria-api'
import { formatDateTime } from '@/lib/format'
import { cores, espaco, fonte, peso, raio, vidro } from '@/theme/tokens'
import { criarEstilos } from '@/theme/estilos'
import { quantos } from '@/lib/plural'

/**
 * Auditoria de todas as lojas — NR-251, DEC-033, o par da tela do web.
 *
 * O mesmo caminho da auditoria da loja: abre pelas pessoas que agiram (agora
 * em qualquer loja, com em quantas), e tocar numa mostra a trilha dela, com a
 * loja de cada registro. So o Super Admin chega aqui — e o servidor recusa a
 * quem nao e.
 */
export default function AuditoriaDaPlataforma() {
  const [pessoas, setPessoas] = useState<PessoaDaPlataforma[] | null>(null)
  const [erro, setErro] = useState<string | null>(null)
  const [pessoa, setPessoa] = useState<PessoaDaPlataforma | null>(null)
  const [trilha, setTrilha] = useState<RegistroDaPlataforma[]>([])
  const [total, setTotal] = useState(0)
  const [pagina, setPagina] = useState(1)
  const [carregando, setCarregando] = useState(false)

  useEffect(() => {
    let cancelado = false
    void (async () => {
      const r = await listarPessoasDaPlataforma()
      if (cancelado) return
      if (r.ok) setPessoas(r.dados)
      else setErro(r.erro)
    })()
    return () => {
      cancelado = true
    }
  }, [])

  const abrir = useCallback(async (p: PessoaDaPlataforma, pag: number) => {
    setCarregando(true)
    const r = await listarTrilhaDaPlataforma({ actorId: p.actorId, page: pag })
    setCarregando(false)
    if (!r.ok) {
      setErro(r.erro)
      return
    }
    setErro(null)
    setPessoa(p)
    setPagina(pag)
    setTotal(r.dados.total)
    setTrilha((atual) => (pag === 1 ? r.dados.entries : [...atual, ...r.dados.entries]))
  }, [])

  return (
    <View style={estilos.bloco}>
      {erro !== null ? <Text style={estilos.erro}>{erro}</Text> : null}

      {pessoa === null ? (
        <>
          <Text style={estilos.ajuda}>
            Quem agiu em todas as lojas. Nenhum registro pode ser apagado ou editado.
          </Text>
          {pessoas === null ? (
            erro === null ? (
              <Vazio titulo="Carregando" descricao="Buscando quem agiu nas lojas." />
            ) : null
          ) : pessoas.length === 0 ? (
            <Vazio titulo="Nada registrado ainda" />
          ) : (
            pessoas.map((p) => (
              <Pressable
                key={p.actorId}
                style={estilos.cartao}
                onPress={() => void abrir(p, 1)}
                accessibilityRole="button"
              >
                <Text style={estilos.nome}>{p.actorName ?? 'Usuário removido'}</Text>
                <Text style={estilos.apoio}>
                  {quantos(p.entries, 'registro')} em {quantos(p.companies, 'loja')} · último em{' '}
                  {formatDateTime(p.lastActionAt)}
                </Text>
              </Pressable>
            ))
          )}
        </>
      ) : (
        <>
          <View style={estilos.topo}>
            <View style={estilos.topoTexto}>
              <Text style={estilos.titulo}>{pessoa.actorName ?? 'Usuário removido'}</Text>
              <Text style={estilos.apoio}>{quantos(total, 'registro')} em todas as lojas</Text>
            </View>
            <Botao variante="secundario" onPress={() => setPessoa(null)}>
              Pessoas
            </Botao>
          </View>

          {trilha.map((r) => (
            <View key={r.id} style={estilos.cartao}>
              <Text style={estilos.nome}>
                {ROTULO_ACAO[r.action] ?? r.action} · {ROTULO_ENTIDADE[r.entity] ?? r.entity}
              </Text>
              <Text style={estilos.loja}>{r.companyName ?? 'Loja removida'}</Text>
              <Text style={estilos.apoio}>
                {formatDateTime(r.occurredAt)} · {ROTULO_CANAL[r.channel] ?? r.channel}
              </Text>
            </View>
          ))}
          {trilha.length < total ? (
            <Botao
              variante="secundario"
              carregando={carregando}
              onPress={() => void abrir(pessoa, pagina + 1)}
              largura
            >
              Carregar mais
            </Botao>
          ) : null}
        </>
      )}
    </View>
  )
}

const estilos = criarEstilos(() => ({
  bloco: { gap: espaco.sm },
  ajuda: { fontSize: fonte.pequeno, color: cores.textoFraco },
  topo: { flexDirection: 'row', alignItems: 'center', gap: espaco.sm },
  topoTexto: { flex: 1, gap: 2 },
  titulo: { fontSize: fonte.corpo, fontWeight: peso.forte, color: cores.texto },
  cartao: {
    ...vidro.peca,
    gap: 2,
    padding: espaco.md,
    borderRadius: raio.md,
  },
  nome: { fontSize: fonte.pequeno, fontWeight: peso.forte, color: cores.texto },
  loja: { fontSize: fonte.micro, fontWeight: peso.forte, color: cores.texto },
  apoio: { fontSize: fonte.micro, color: cores.textoFraco },
  erro: { fontSize: fonte.pequeno, color: cores.erro },
}))
