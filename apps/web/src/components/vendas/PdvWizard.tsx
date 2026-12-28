'use client'

import type { SaleConflict } from '@na-regua/contracts'
import { saleConflictNotice } from '@na-regua/contracts/sale-conflict-notice'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  criarVenda,
  itensQueFaltaram,
  juntarItens,
  totalCarrinho,
  type Desconto,
  type ItemCarrinho,
  type Pagamento,
} from '@/lib/vendas-api'
import {
  listarClientes,
  pendenciasDoCliente,
  salvarCliente,
  type CandidatoCliente,
  type ClienteDaLista,
} from '@/lib/clientes-api'
import { buscarCep, UFS } from '@/lib/empresa-api'
import { carregarOrcamento, type Orcamento } from '@/lib/orcamentos-api'
import { formatDate, formatMoney } from '@/lib/format'
import { novoId } from '@/lib/id'
import {
  maskCEP,
  maskCPF,
  maskPhone,
  validateCPF,
  documentoFormatado,
  telefoneFormatado,
} from '@/lib/validation'
import { Card, EmptyState, PageHeader } from '@/components/ui/UI'
import { SkeletonLinhas } from '@/components/ui/Skeleton'
import { Button, ButtonLink } from '@/components/ui/Button'
import Toast from '@/components/ui/Toast'
import { Spinner } from '@/components/auth/Fields'
import { IconCheck, IconPlus, IconSearch, IconUsers } from '@/components/Icons'
import EtapaCatalogo from './EtapaCatalogo'
import EtapaPagamento from './EtapaPagamento'
import EtapaFiscal from './EtapaFiscal'
import { useSaleUsage } from './use-sale-usage'
import styles from './vendas.module.css'
import ConfirmarDialog from '@/components/app/ConfirmarDialog'
import { useDialogo } from '@/components/app/useDialogo'

type Etapa = 1 | 2 | 3 | 4

const ETAPAS = [
  { id: 1, rotulo: 'Cliente' },
  { id: 2, rotulo: 'Carrinho' },
  { id: 3, rotulo: 'Pagamento' },
  { id: 4, rotulo: 'Nota fiscal' },
] as const

export type ClienteVenda = {
  id: string | null
  nome: string
}

/**
 * Fluxo de venda do balcao.
 *
 * O carrinho vive aqui, no topo do fluxo, e nao em cada etapa — voltar
 * para trocar o cliente ou acrescentar um item nao pode custar o que ja
 * foi montado.
 */
export default function PdvWizard({ orcamentoId = null }: { orcamentoId?: string | null }) {
  const router = useRouter()

  const [etapa, setEtapa] = useState<Etapa>(1)
  const [cliente, setCliente] = useState<ClienteVenda | null>(null)
  /* Aviso de inadimplencia ao iniciar a venda — RF-072. Avisa, nao trava: a
     decisao de vender e do operador, mas ele precisa saber antes do fiado. */
  const [dividaVencida, setDividaVencida] = useState<{ valor: number; desde: string } | null>(null)
  const [itens, setItens] = useState<ItemCarrinho[]>([])
  const [desconto, setDesconto] = useState<Desconto | null>(null)
  const [pagamentos, setPagamentos] = useState<Pagamento[]>([])
  const usage = useSaleUsage({
    isStarted: cliente !== null || itens.length > 0,
    items: itens,
    paymentCount: pagamentos.length,
  })

  /*
   * A chave de idempotencia do fechamento — RNF-043.
   *
   * Num `ref` e nao em estado: ela nao pinta nada na tela, e mudar estado aqui
   * so causaria um render a mais. O que importa e a VIDA dela — nasce na
   * primeira tentativa de fechar e sobrevive a todas as seguintes, ate a venda
   * entrar ou o carrinho ser esvaziado.
   *
   * E o coracao da protecao: o PDV de balcao tem internet ruim, o operador
   * clica de novo, e sem a chave reaproveitada o reenvio vira uma SEGUNDA
   * venda, com segundo estoque baixado e segundo recebivel. Gerar a chave
   * dentro da funcao de envio seria o mesmo que nao ter chave.
   */
  const chaveDeFechamento = useRef<string | null>(null)

  const [vendaId, setVendaId] = useState<string | null>(null)
  const [vendaNumero, setVendaNumero] = useState<string | null>(null)
  const [fechando, setFechando] = useState(false)
  const [toast, setToast] = useState<{ msg: string; tone: 'success' | 'error' } | null>(null)
  /** O orcamento que esta virando venda — NR-159. */
  const [orcamento, setOrcamento] = useState<Orcamento | null>(null)
  /** Uma tentativa ficou sem resposta: a venda pode ter entrado — TRI-017. */
  const [podeTerEntrado, setPodeTerEntrado] = useState(false)
  /** O servidor ja tem uma venda no lugar desta — TRI-017, TRI-023. */
  const [conflito, setConflito] = useState<SaleConflict | null>(null)

  /** Escolhe o cliente e confere se ele tem conta vencida — RF-072. */
  const escolherCliente = useCallback((c: ClienteVenda) => {
    setCliente(c)
    setEtapa(2)
    setDividaVencida(null)
    /* Venda de balcao sem cliente (`id` nulo) nao tem divida a conferir. */
    const id = c?.id ?? null
    if (id !== null) {
      void pendenciasDoCliente(id).then((r) => {
        if (!r.ok) return
        const vencidas = r.dados.filter((p) => p.status === 'vencido')
        if (vencidas.length === 0) return
        setDividaVencida({
          valor: vencidas.reduce((acc, p) => acc + p.valor, 0),
          desde: vencidas.map((p) => p.vencimento).sort()[0]!,
        })
      })
    }
  }, [])

  /* Com `?orcamento=`, o carrinho chega montado com os precos prometidos e o
     cliente do orcamento ja escolhido — achado do QA ("ao confirmar a venda
     ja trazer o cliente informado no orcamento"). O orcamento antigo, que so
     tinha o nome digitado, ainda pede o cliente aqui. */
  useEffect(() => {
    if (orcamentoId === null) return
    let cancelado = false
    void carregarOrcamento(orcamentoId).then((r) => {
      if (cancelado) return
      if (!r.ok) return setToast({ msg: r.erro, tone: 'error' })
      if (r.dados.status !== 'open') {
        return setToast({
          msg: `O orçamento nº ${r.dados.number} não está mais em aberto.`,
          tone: 'error',
        })
      }
      const ativos = r.dados.items.filter((i) => i.isActive)
      const doOrcamento = ativos.map((i) => ({
        produtoId: i.productId,
        codigo: i.code,
        descricao: i.description,
        precoUnitario: i.unitPriceCents / 100,
        precoCusto: i.costPriceCents / 100,
        quantidade: i.quantity,
        estoqueDisponivel: i.stock,
      }))
      /* O que a pessoa ja tinha posto enquanto ele carregava continua — TRI-016. */
      setItens((atual) => juntarItens(doOrcamento, atual))
      if (r.dados.discountCents > 0) {
        setDesconto({ tipo: 'valor', quantia: r.dados.discountCents / 100 })
      }
      setOrcamento(r.dados)
      const comCliente = r.dados.customerId !== null
      if (comCliente) {
        escolherCliente({ id: r.dados.customerId, nome: r.dados.customerName ?? 'Cliente' })
      }
      setToast({
        msg:
          ativos.length < r.dados.items.length
            ? `Orçamento nº ${r.dados.number} carregado, sem os produtos que foram inativados.`
            : comCliente
              ? `Orçamento nº ${r.dados.number} carregado para ${r.dados.customerName}. Confira os itens e siga para o pagamento.`
              : `Orçamento nº ${r.dados.number} carregado. Escolha o cliente para seguir.`,
        tone: ativos.length < r.dados.items.length ? 'error' : 'success',
      })
    })
    return () => {
      cancelado = true
    }
  }, [orcamentoId, escolherCliente])

  const total = useMemo(() => totalCarrinho(itens, desconto), [itens, desconto])

  /** Fecha a venda no servidor antes de entrar na etapa fiscal. */
  const fecharVenda = useCallback(async () => {
    setFechando(true)
    usage.closing()

    /* `??=`: so gera na primeira vez. Uma retentativa reusa a mesma. */
    chaveDeFechamento.current ??= novoId()

    /* O servidor recalcula preco, imposto e taxa — o total daqui e so
       referencia para o operador conferir na tela. */
    const r = await criarVenda(
      {
        clienteId: cliente?.id ?? null,
        clienteNome: cliente?.nome ?? 'Venda sem cliente',
        itens,
        desconto,
        pagamentos,
        ...(orcamento === null ? {} : { orcamentoId: orcamento.id }),
      },
      chaveDeFechamento.current,
    )
    setFechando(false)

    if (!r.ok) {
      /* A chave FICA: o erro pode ter sido a resposta se perdendo depois de a
         venda entrar, e uma chave nova na proxima tentativa criaria a segunda. */
      if (r.foiRecusada) usage.refused()
      if (r.conflito !== undefined) return setConflito(r.conflito)
      if (r.semResposta) setPodeTerEntrado(true)
      setToast({ msg: r.error, tone: 'error' })
      return
    }
    usage.completed()

    if (r.avisosDeEstoque.length > 0) {
      /* RF-028: vender sem saldo nao e recusado, mas o operador precisa saber. */
      setToast({ msg: r.avisosDeEstoque.join(' '), tone: 'error' })
    } else if (r.reenvio) {
      setToast({ msg: `Esta venda já tinha sido fechada (nº ${r.numero}).`, tone: 'success' })
    }

    setVendaId(r.id)
    setVendaNumero(r.numero)
    setEtapa(4)
  }, [cliente, itens, desconto, pagamentos, orcamento, usage])

  function cancelarVenda() {
    usage.abandon()
    /* Carrinho novo, chave nova: a proxima venda nao pode ser confundida com
       esta pelo servidor. */
    chaveDeFechamento.current = null
    setItens([])
    setDesconto(null)
    setPagamentos([])
    setCliente(null)
    setOrcamento(null)
    setEtapa(1)
    setPodeTerEntrado(false)
    setToast(
      podeTerEntrado
        ? { msg: 'Carrinho esvaziado. Confira em Vendas se a venda entrou.', tone: 'error' }
        : { msg: 'Venda cancelada. O carrinho foi esvaziado.', tone: 'success' },
    )
  }

  /** Outra venda, com chave nova, so com o que a gravada nao tem — TRI-017. */
  function venderOQueFaltou(faltaram: { productId: string; quantity: number }[]) {
    /* A primeira ja entrou, e o servidor a contou: esta e outra — NR-413. */
    usage.completed()
    usage.start()
    chaveDeFechamento.current = null
    setItens(itensQueFaltaram(itens, faltaram))
    setDesconto(null)
    setPagamentos([])
    setOrcamento(null)
    setPodeTerEntrado(false)
    setConflito(null)
    setEtapa(2)
  }

  const aviso =
    conflito &&
    saleConflictNotice(
      conflito,
      itens.map((i) => ({ productId: i.produtoId, description: i.descricao })),
    )

  return (
    <>
      <PageHeader
        title="Nova venda"
        subtitle={
          cliente
            ? `${cliente.nome}${itens.length ? ` · ${itens.length} item(ns) · ${formatMoney(total)}` : ''}`
            : orcamento
              ? `Orçamento nº ${orcamento.number}`
              : 'Balcão'
        }
        actions={
          <ButtonLink href="/app/vendas" variant="secondary">
            Sair do PDV
          </ButtonLink>
        }
      />

      {/* --- Stepper --- */}
      <ol className={styles.stepper} aria-label="Etapas da venda">
        {ETAPAS.map((e) => {
          const feita = e.id < etapa
          const atual = e.id === etapa
          return (
            <li
              key={e.id}
              className={`${styles.step} ${feita ? styles.stepFeito : ''} ${atual ? styles.stepAtual : ''}`}
              aria-current={atual ? 'step' : undefined}
            >
              <span className={styles.stepMarca}>{feita ? <IconCheck size={13} /> : e.id}</span>
              <span className={styles.stepRotulo}>{e.rotulo}</span>
            </li>
          )
        })}
      </ol>

      {/* ============ Etapa 1: cliente ============ */}
      {etapa === 1 ? <EtapaCliente selecionado={cliente} onSelecionar={escolherCliente} /> : null}

      {etapa === 2 && dividaVencida !== null && cliente !== null ? (
        <p className={styles.aviso} role="alert">
          {cliente.nome} tem {formatMoney(dividaVencida.valor)} em contas vencidas desde{' '}
          {formatDate(dividaVencida.desde)}. Confira antes de vender no fiado.
        </p>
      ) : null}

      {/* ============ Etapa 2: catalogo e carrinho ============ */}
      {etapa === 2 ? (
        <EtapaCatalogo
          itens={itens}
          desconto={desconto}
          podeTerEntrado={podeTerEntrado}
          onItens={setItens}
          onDesconto={setDesconto}
          clienteId={cliente?.id ?? null}
          clienteNome={cliente?.nome ?? 'Venda sem cliente'}
          onVoltar={() => setEtapa(1)}
          onAvancar={() => setEtapa(3)}
          onCancelar={cancelarVenda}
        />
      ) : null}

      {/* ============ Etapa 3: pagamento ============ */}
      {etapa === 3 ? (
        <EtapaPagamento
          total={total}
          temCliente={(cliente?.id ?? null) !== null}
          pagamentos={pagamentos}
          onPagamentos={setPagamentos}
          onVoltar={() => setEtapa(2)}
          onConcluir={fecharVenda}
          fechando={fechando}
        />
      ) : null}

      {/* ============ Etapa 4: nota fiscal ============ */}
      {etapa === 4 && vendaId ? (
        <EtapaFiscal
          vendaId={vendaId}
          vendaNumero={vendaNumero ?? ''}
          total={total}
          onConcluir={() => router.push('/app/vendas')}
        />
      ) : null}

      {conflito && aviso ? (
        <ConfirmarDialog
          titulo={aviso.title}
          descricao={aviso.lines[0]!}
          detalhe={
            <ul className={styles.semEstoqueLista}>
              {aviso.lines.slice(1).map((linha) => (
                <li key={linha}>{linha}</li>
              ))}
            </ul>
          }
          rotuloConfirmar={
            aviso.canSellMissing
              ? 'Vender só o que faltou'
              : `Ver a venda nº ${conflito.sale.number}`
          }
          rotuloDesistir="Voltar"
          onConfirmar={() => {
            if (aviso.canSellMissing && conflito.reason === 'sale_already_registered') {
              return venderOQueFaltou(conflito.missingItems)
            }
            router.push(`/app/vendas/${conflito.sale.id}`)
          }}
          onCancelar={() => setConflito(null)}
        />
      ) : null}

      {toast ? (
        <Toast message={toast.msg} tone={toast.tone} onClose={() => setToast(null)} />
      ) : null}
    </>
  )
}

/* ================================================================== *
 * Etapa 1 — selecionar cliente
 * ================================================================== */

function EtapaCliente({
  selecionado,
  onSelecionar,
}: {
  selecionado: ClienteVenda | null
  onSelecionar: (cliente: ClienteVenda) => void
}) {
  const [busca, setBusca] = useState('')
  const [cadastrando, setCadastrando] = useState(false)

  const [encontrados, setEncontrados] = useState<ClienteDaLista[]>([])
  const [carregando, setCarregando] = useState(true)
  const [erro, setErro] = useState<string | null>(null)

  /*
   * A busca e do SERVIDOR, e nao um filtro sobre uma lista carregada.
   *
   * Antes esta etapa lia `lib/mock-data`: o balcao procurava a Dona Marta que
   * acabou de cadastrar e ela nao existia — apareciam sempre os mesmos cinco
   * nomes de exemplo, de outra loja.
   *
   * Filtrar no navegador tambem nao serve: uma mercearia com tres mil clientes
   * traria tres mil linhas para mostrar seis.
   */
  const buscar = useCallback(async (termo: string) => {
    const r = await listarClientes({ termo })
    setCarregando(false)

    if (!r.ok) {
      setErro(r.erro)
      return
    }

    setErro(null)
    /* Seis cabem na tela sem rolagem, e no balcao rolar com fila atras custa
       mais que refinar a busca. */
    setEncontrados(r.dados.clientes.slice(0, 6))
  }, [])

  useEffect(() => {
    /*
     * Espera a digitacao parar. Sem isso "Maria" dispara cinco buscas, e a
     * resposta de "Mar" pode chegar depois da de "Maria" — a lista mostraria o
     * resultado anterior sobre o campo com o termo atual.
     */
    const t = setTimeout(() => {
      void buscar(busca)
    }, 300)

    return () => clearTimeout(t)
  }, [busca, buscar])

  return (
    <>
      <Card title="Para quem é a venda">
        <label className={styles.busca}>
          <IconSearch size={17} />
          <input
            type="search"
            value={busca}
            onChange={(e) => setBusca(e.target.value)}
            placeholder="Buscar por nome ou CPF/CNPJ"
            aria-label="Buscar cliente"
            autoFocus
          />
        </label>

        {carregando ? (
          <SkeletonLinhas />
        ) : erro !== null ? (
          <EmptyState
            title="Não foi possível buscar"
            /* O caminho de seguir sem identificar continua aberto: a venda nao
               pode parar porque a busca de cliente falhou. */
            description={`${erro} Você ainda pode seguir sem identificar o cliente.`}
          />
        ) : encontrados.length === 0 ? (
          <EmptyState
            title="Nenhum cliente encontrado"
            description="Cadastre na hora ou siga sem identificar o cliente."
            action={
              <Button onClick={() => setCadastrando(true)}>
                <IconPlus size={16} />
                Cadastrar cliente
              </Button>
            }
          />
        ) : (
          <ul className={styles.clientes}>
            {encontrados.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  className={`${styles.cliente} ${selecionado?.id === c.id ? styles.clienteAtivo : ''}`}
                  onClick={() => onSelecionar({ id: c.id, nome: c.nome })}
                >
                  <span className={styles.clienteAvatar} aria-hidden="true">
                    {c.nome.slice(0, 2).toUpperCase()}
                  </span>
                  <span className={styles.clientePrincipal}>
                    <strong>{c.nome}</strong>
                    {/* Cliente so com nome e legitimo (RF-009): o traco e
                        honesto, e "000.000.000-00" nao seria. */}
                    <span>{documentoFormatado(c.documento) || 'sem documento'}</span>
                  </span>
                  <span className={styles.clienteContato}>
                    {telefoneFormatado(c.celular) || '—'}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className={styles.clienteAcoes}>
          <Button variant="secondary" onClick={() => setCadastrando(true)}>
            <IconPlus size={16} />
            Cadastrar novo
          </Button>

          {/* Balcao costuma vender sem identificar — o caminho precisa ser
              tao rapido quanto escolher um cliente. */}
          <Button
            variant="ghost"
            onClick={() => onSelecionar({ id: null, nome: 'Venda sem cliente' })}
          >
            <IconUsers size={16} />
            Seguir sem identificar
          </Button>
        </div>
      </Card>

      {cadastrando ? (
        <CadastroRapido
          onCriado={(criado) => {
            setCadastrando(false)
            /* Com o ID de verdade: antes vinha `id: null` e a venda era
               gravada como "sem cliente" logo depois de o operador cadastrar
               a pessoa. O fiado e o historico dela ficavam sem dono. */
            onSelecionar(criado)
            void buscar(busca)
          }}
          onCancelar={() => setCadastrando(false)}
        />
      ) : null}
    </>
  )
}

/* ================================================================== *
 * Cadastro rápido de cliente, sem sair do fluxo
 * ================================================================== */

function CadastroRapido({
  onCriado,
  onCancelar,
}: {
  onCriado: (cliente: ClienteVenda) => void
  onCancelar: () => void
}) {
  const [nome, setNome] = useState('')
  const [documento, setDocumento] = useState('')
  const [celular, setCelular] = useState('')
  const [cep, setCep] = useState('')
  const [rua, setRua] = useState('')
  const [numero, setNumero] = useState('')
  const [bairro, setBairro] = useState('')
  const [cidade, setCidade] = useState('')
  const [uf, setUf] = useState('')
  const [erro, setErro] = useState<string | null>(null)
  const [salvando, setSalvando] = useState(false)
  const painel = useRef<HTMLDivElement>(null)
  useDialogo(painel, onCancelar, salvando)

  /**
   * Clientes parecidos, quando a api acha telefone ou documento repetido.
   *
   * Nao e erro, e pergunta — e no balcao ela tem resposta imediata, com a
   * pessoa na frente. Recusar automaticamente travaria o cadastro de dois
   * irmaos com o telefone de casa, que acontece.
   */
  const [duplicados, setDuplicados] = useState<CandidatoCliente[] | null>(null)

  const digitos = (v: string) => v.replace(/\D/g, '')

  /*
   * O telefone vai INTEIRO no campo `celular`, e o `ddd` fica vazio.
   *
   * `salvarCliente` junta os dois (`${ddd}${celular}`) e limpa a pontuacao, e
   * o resultado e o mesmo — separar aqui so para juntar la seria trabalho para
   * criar o estado invalido "DDD de um lugar, numero de outro".
   */
  const dadosDoFormulario = () => {
    return {
      tipoPessoa: 'fisica' as const,
      documento: digitos(documento),
      nome: nome.trim(),
      /* O cadastro rapido do PDV e sempre pessoa fisica (logo acima), e pessoa
         fisica nao tem nome fantasia. */
      nomeFantasia: '',
      ddd: '',
      celular: digitos(celular),
      email: '',
      limiteFiado: '',
      cep: digitos(cep),
      logradouro: rua.trim(),
      numero: numero.trim(),
      complemento: '',
      bairro: bairro.trim(),
      cidade: cidade.trim(),
      uf,
    }
  }

  /* CEP completo preenche o resto. So o que veio: CEP de cidade inteira nao
     tem rua, e apagar a rua que a pessoa ja digitou seria pior que nao ajudar. */
  async function mudarCep(valor: string) {
    const mascarado = maskCEP(valor)
    setCep(mascarado)
    if (digitos(mascarado).length !== 8) return
    const r = await buscarCep(mascarado)
    if (!r.ok) return
    if (r.endereco.logradouro) setRua(r.endereco.logradouro)
    if (r.endereco.bairro) setBairro(r.endereco.bairro)
    if (r.endereco.cidade) setCidade(r.endereco.cidade)
    if (r.endereco.uf) setUf(r.endereco.uf)
  }

  async function enviar(confirmandoDuplicado: boolean) {
    setErro(null)
    setSalvando(true)

    const dados = dadosDoFormulario()
    const r = await salvarCliente(dados, { permitirDuplicado: confirmandoDuplicado })
    setSalvando(false)

    if (r.ok) {
      onCriado({ id: r.id, nome: dados.nome })
      return
    }

    if ('duplicados' in r) {
      setDuplicados(r.duplicados)
      return
    }

    setErro(r.error)
  }

  async function salvar(event: React.FormEvent) {
    event.preventDefault()

    if (!nome.trim()) {
      setErro('Informe o nome.')
      return
    }

    /* CPF opcional desde a revisao da DEC-025 (2026-11-18): o cadastro rapido
       e sempre pessoa fisica. Digitado, tem de ser valido. */
    const erroDoc = digitos(documento) === '' ? null : validateCPF(documento)
    if (erroDoc) {
      setErro(erroDoc)
      return
    }

    /* Celular obrigatorio (NR-142). Endereco opcional desde a revisao da
       DEC-025 (2026-11-15) — mas, comecado, completo. Mesma regra do
       contrato, conferida aqui para nao ir a rede so para ouvir "invalido". */
    const so = digitos(celular)
    if (so.length !== 10 && so.length !== 11) {
      setErro('Informe o celular com DDD.')
      return
    }
    const enderecoEmBranco = [cep, rua, numero, bairro, cidade, uf].every((v) => !v?.trim())
    if (!enderecoEmBranco) {
      if (digitos(cep).length !== 8) {
        setErro('Informe o CEP (ou deixe o endereço todo em branco).')
        return
      }
      const faltando = [
        [rua, 'a rua'],
        [numero, 'o número (ou s/n)'],
        [bairro, 'o bairro'],
        [cidade, 'a cidade'],
        [uf, 'a UF'],
      ].find(([valor]) => !valor?.trim())
      if (faltando) {
        setErro(`Informe ${faltando[1]} (ou deixe o endereço todo em branco).`)
        return
      }
    }

    await enviar(false)
  }

  return (
    <div className={styles.dialogRoot}>
      <button
        type="button"
        className={styles.dialogBackdrop}
        onClick={onCancelar}
        aria-label="Fechar"
      />

      <div
        ref={painel}
        tabIndex={-1}
        className={styles.dialogPainel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="cadastro-rapido"
      >
        <h2 id="cadastro-rapido" className={styles.dialogTitulo}>
          Cadastro rápido
        </h2>
        <p className={styles.dialogTexto}>
          Nome e celular. CPF e endereço são opcionais (o CEP preenche o resto); sem eles, a nota
          sai sem identificar o cliente, e o endereço será pedido para emitir nota de serviço.
          E-mail e limite do fiado podem ser completados depois em Clientes.
        </p>

        {duplicados !== null ? (
          <div className={styles.duplicados} role="alert">
            <p>
              Já existe cliente com este telefone ou documento. Escolha um deles ou cadastre mesmo
              assim.
            </p>
            <ul>
              {duplicados.map((d) => (
                <li key={d.id}>
                  <button
                    type="button"
                    className={styles.duplicado}
                    onClick={() => onCriado({ id: d.id, nome: d.name })}
                  >
                    <strong>{d.name}</strong>
                    <span>
                      {telefoneFormatado(d.phone) ||
                        documentoFormatado(d.document) ||
                        'sem contato'}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            <div className={styles.dialogAcoes}>
              <Button variant="secondary" onClick={() => setDuplicados(null)} disabled={salvando}>
                Voltar
              </Button>
              <Button onClick={() => void enviar(true)} disabled={salvando}>
                {salvando ? (
                  <>
                    <Spinner size={15} />
                    Salvando...
                  </>
                ) : (
                  'É outra pessoa, cadastrar'
                )}
              </Button>
            </div>
          </div>
        ) : null}

        <form
          onSubmit={salvar}
          noValidate
          className={styles.formCampos}
          hidden={duplicados !== null}
        >
          <label className={styles.campo}>
            <span>Nome</span>
            <input
              className={styles.input}
              value={nome}
              onChange={(e) => setNome(e.target.value)}
              autoFocus
            />
          </label>

          <label className={styles.campo}>
            <span>CPF (opcional)</span>
            <input
              className={styles.input}
              value={documento}
              onChange={(e) => setDocumento(maskCPF(e.target.value))}
              placeholder="000.000.000-00"
              inputMode="numeric"
            />
          </label>

          <label className={styles.campo}>
            {/*
              Com DDD. A mascara antiga cortava em nove digitos e o contrato
              exige dez ou onze: com o mock isso nunca aparecia, e com a
              chamada de verdade todo cadastro com celular seria recusado.
            */}
            <span>Celular com DDD</span>
            <input
              className={styles.input}
              value={celular}
              onChange={(e) => setCelular(maskPhone(e.target.value))}
              placeholder="(41) 99876-5432"
              inputMode="tel"
            />
          </label>

          <div className={styles.formLinha}>
            <label className={styles.campo}>
              <span>CEP</span>
              <input
                className={styles.input}
                value={cep}
                onChange={(e) => void mudarCep(e.target.value)}
                placeholder="00000-000"
                inputMode="numeric"
              />
            </label>
            <label className={styles.campo}>
              <span>Número</span>
              <input
                className={styles.input}
                value={numero}
                onChange={(e) => setNumero(e.target.value)}
              />
            </label>
          </div>

          <label className={styles.campo}>
            <span>Rua</span>
            <input className={styles.input} value={rua} onChange={(e) => setRua(e.target.value)} />
          </label>

          <label className={styles.campo}>
            <span>Bairro</span>
            <input
              className={styles.input}
              value={bairro}
              onChange={(e) => setBairro(e.target.value)}
            />
          </label>

          <div className={styles.formLinha}>
            <label className={styles.campo}>
              <span>Cidade</span>
              <input
                className={styles.input}
                value={cidade}
                onChange={(e) => setCidade(e.target.value)}
              />
            </label>
            <label className={styles.campo}>
              <span>UF</span>
              <select className={styles.input} value={uf} onChange={(e) => setUf(e.target.value)}>
                <option value="">—</option>
                {UFS.map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {erro ? (
            <p className={styles.erro} role="alert">
              {erro}
            </p>
          ) : null}

          <div className={styles.dialogAcoes}>
            <Button variant="secondary" onClick={onCancelar} disabled={salvando}>
              Cancelar
            </Button>
            <Button type="submit" disabled={salvando}>
              {salvando ? (
                <>
                  <Spinner size={15} />
                  Salvando...
                </>
              ) : (
                'Cadastrar e continuar'
              )}
            </Button>
          </div>
        </form>
      </div>
    </div>
  )
}
