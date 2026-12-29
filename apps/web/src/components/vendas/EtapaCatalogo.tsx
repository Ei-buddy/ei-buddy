'use client'

import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useState, useRef, type Dispatch, type SetStateAction } from 'react'
import {
  carregarCatalogo,
  type ProdutoDoCatalogo,
  juntarItens,
  paraItemCarrinho,
  buscarPorEan,
  subtotalCarrinho,
  subtotalItem,
  totalCarrinho,
  valorDesconto,
  type Desconto,
  type ItemCarrinho,
} from '@/lib/vendas-api'
import { diaLocal, formatMoney } from '@/lib/format'
import { criarOrcamento } from '@/lib/orcamentos-api'
import { Badge, Card, EmptyState } from '@/components/ui/UI'
import { SkeletonCartoes } from '@/components/ui/Skeleton'
import { Button } from '@/components/ui/Button'
import Toast from '@/components/ui/Toast'
import ConfirmarDialog from '@/components/app/ConfirmarDialog'
import LeitorCodigoBarras from '@/components/app/LeitorCodigoBarras'
import FotoDoProduto from '@/components/arquivos/FotoDoProduto'
import { IconBarcode, IconBox, IconClose, IconSearch, IconTrash } from '@/components/Icons'
import styles from './vendas.module.css'
import { reaisDoTexto } from '@/lib/valor'
import { useDialogo } from '@/components/app/useDialogo'

export default function EtapaCatalogo({
  itens,
  desconto,
  podeTerEntrado,
  onItens,
  onDesconto,
  clienteId,
  clienteNome,
  onVoltar,
  onAvancar,
  onCancelar,
}: {
  itens: ItemCarrinho[]
  desconto: Desconto | null
  /** Uma tentativa de fechar ficou sem resposta — TRI-017. */
  podeTerEntrado: boolean
  /** Sempre com funcao: quem espera a rede escreve sobre o carrinho de agora — TRI-016. */
  onItens: Dispatch<SetStateAction<ItemCarrinho[]>>
  onDesconto: (desconto: Desconto | null) => void
  /** Nulo na venda sem cliente — e orcamento sem cliente nao se salva. */
  clienteId: string | null
  clienteNome: string
  onVoltar: () => void
  onAvancar: () => void
  onCancelar: () => void
}) {
  const [busca, setBusca] = useState('')
  const [lendoCodigo, setLendoCodigo] = useState(false)
  /** Codigos lidos que a rede ainda nao respondeu. Com algum, a venda nao sai daqui. */
  const [leiturasPendentes, setLeiturasPendentes] = useState(0)
  const [carrinhoAberto, setCarrinhoAberto] = useState(false)
  const gaveta = useRef<HTMLElement>(null)
  const barraDoCarrinho = useRef<HTMLButtonElement>(null)

  /* Quem usa teclado segue o carrinho: a barra que o abre fica atras dele. */
  useEffect(() => {
    if (!carrinhoAberto) return
    const barra = barraDoCarrinho.current
    const carrinho = gaveta.current
    if (document.activeElement === barra) carrinho?.focus({ preventScroll: true })
    return () => {
      if (carrinho?.contains(document.activeElement)) barra?.focus({ preventScroll: true })
    }
  }, [carrinhoAberto])
  const [dandoDesconto, setDandoDesconto] = useState(false)
  const [cancelando, setCancelando] = useState(false)
  const [confirmandoEstoque, setConfirmandoEstoque] = useState(false)
  const [salvandoOrcamento, setSalvandoOrcamento] = useState(false)
  const router = useRouter()
  const [toast, setToast] = useState<{ msg: string; tone: 'success' | 'error' } | null>(null)

  /*
   * O catalogo vem do SERVIDOR (RF-019), e nao de uma lista carregada inteira.
   *
   * Carregar tudo para filtrar aqui custa a primeira abertura da tela e piora
   * conforme a loja cresce — o contrario do que deveria. Uma mercearia tem
   * milhares de itens.
   *
   * Some com ele o filtro por CATEGORIA: a api guarda `category` texto e nao ha
   * cadastro de categoria com nome, entao o seletor so poderia mostrar uuid.
   * Filtro que o lojista nao consegue ler e pior que filtro nenhum — ele volta
   * quando as categorias existirem de verdade.
   */
  const [catalogo, setCatalogo] = useState<ProdutoDoCatalogo[]>([])
  const [carregandoCatalogo, setCarregandoCatalogo] = useState(true)
  const [erroCatalogo, setErroCatalogo] = useState<string | null>(null)

  const buscarCatalogo = useCallback(async (termo: string) => {
    const r = await carregarCatalogo(termo)
    setCarregandoCatalogo(false)

    if (!r.ok) {
      setErroCatalogo(r.error)
      return
    }

    setErroCatalogo(null)
    setCatalogo(r.produtos)
  }, [])

  useEffect(() => {
    /*
     * Espera antes de perguntar: sem isto cada tecla vira um pedido, e o balcao
     * digita rapido. 300ms e curto o bastante para nao parecer travado e longo
     * o bastante para "cafe" ser uma consulta, e nao quatro.
     */
    const timer = setTimeout(() => {
      void (async () => {
        await buscarCatalogo(busca)
      })()
    }, 300)

    return () => clearTimeout(timer)
  }, [busca, buscarCatalogo])

  const subtotal = subtotalCarrinho(itens)
  const abatimento = valorDesconto(subtotal, desconto)
  const total = totalCarrinho(itens, desconto)
  const quantidadeTotal = itens.reduce((acc, i) => acc + i.quantidade, 0)
  const buscandoCodigo = leiturasPendentes > 0
  /* Linhas que passam do saldo — RF-028: avisa e pede a decisao do operador. */
  const semEstoque = itens.filter((i) => i.quantidade > i.estoqueDisponivel)

  function finalizar() {
    if (semEstoque.length > 0) {
      setConfirmandoEstoque(true)
      return
    }
    onAvancar()
  }

  /* ---------------------------------------------------------------- *
   * Carrinho
   * ---------------------------------------------------------------- */

  function adicionar(produtoId: string) {
    const produto = catalogo.find((p) => p.id === produtoId)
    if (!produto) return

    const existente = itens.find((i) => i.produtoId === produtoId)

    if (existente) {
      /* Nao trava a venda por estoque: o balcao pode ter mercadoria que o
         sistema ainda nao registrou. Avisa e deixa seguir. */
      if (existente.quantidade + 1 > existente.estoqueDisponivel) {
        setToast({
          msg: `Estoque de ${produto.descricao} é ${existente.estoqueDisponivel} un.`,
          tone: 'error',
        })
      }
    }

    onItens((atual) => juntarItens(atual, [paraItemCarrinho(produto)]))
  }

  function alterarQuantidade(produtoId: string, quantidade: number) {
    if (quantidade <= 0) {
      onItens((atual) => atual.filter((i) => i.produtoId !== produtoId))
      return
    }
    const item = itens.find((i) => i.produtoId === produtoId)
    if (item && quantidade > item.estoqueDisponivel && item.quantidade <= item.estoqueDisponivel) {
      setToast({
        msg: `Estoque de ${item.descricao} é ${item.estoqueDisponivel} un.`,
        tone: 'error',
      })
    }
    onItens((atual) => atual.map((i) => (i.produtoId === produtoId ? { ...i, quantidade } : i)))
  }

  async function lerCodigo(codigo: string) {
    setLeiturasPendentes((n) => n + 1)
    const leitura = await buscarPorEan(codigo)
    setLeiturasPendentes((n) => n - 1)
    if (leitura.situacao === 'falhou') {
      setToast({ msg: `Código ${codigo} não entrou no carrinho. ${leitura.erro}`, tone: 'error' })
      return
    }
    if (leitura.situacao === 'fora-do-catalogo') {
      setToast({ msg: `Código ${codigo} não está no catálogo.`, tone: 'error' })
      return
    }
    const { produto } = leitura

    /*
     * Entra no carrinho direto, sem depender de o produto estar na lista
     * visivel: o leitor acha um item que a busca atual nao mostra, e obrigar o
     * operador a limpar o filtro antes de bipar seria o oposto do que o leitor
     * existe para fazer.
     */
    onItens((atual) => juntarItens(atual, [paraItemCarrinho(produto)]))
    setToast({ msg: `${produto.descricao} adicionado.`, tone: 'success' })
  }

  /* ---------------------------------------------------------------- *
   * Orcamento em PDF
   * ---------------------------------------------------------------- */

  /**
   * Salva o carrinho como ORCAMENTO de verdade — NR-164.
   *
   * Antes isto abria uma janela de impressao com o carrinho e nada ficava
   * guardado: o lojista nao achava o orcamento depois, nem dava para
   * converte-lo em venda. Agora vira um orcamento numerado (NR-159), com os
   * mesmos precos e desconto, e a ficha dele abre para imprimir ou mandar
   * pelo WhatsApp.
   */
  async function salvarComoOrcamento() {
    /* O orcamento exige o cliente do cadastro — achado do QA. */
    if (clienteId === null) {
      setToast({
        msg: 'Para salvar como orçamento, volte e escolha o cliente.',
        tone: 'error',
      })
      return
    }
    setSalvandoOrcamento(true)
    const r = await criarOrcamento({
      customerId: clienteId,
      items: itens.map((i) => ({
        productId: i.produtoId,
        quantity: i.quantidade,
        unitPriceCents: Math.round(i.precoUnitario * 100),
      })),
      validUntil: diaLocal(new Date(Date.now() + 7 * 86_400_000)),
      ...(abatimento > 0 ? { discountCents: Math.round(abatimento * 100) } : {}),
    })
    setSalvandoOrcamento(false)
    if (!r.ok) {
      setToast({ msg: r.erro, tone: 'error' })
      return
    }
    router.push(`/app/orcamentos/${r.dados.id}`)
  }

  return (
    <>
      <div className={styles.pdvGrid}>
        {/* ============ Catalogo ============ */}
        <Card>
          <div className={styles.catalogoBarra}>
            <label className={styles.busca}>
              <IconSearch size={17} />
              <input
                type="search"
                value={busca}
                onChange={(e) => setBusca(e.target.value)}
                placeholder="Buscar produto"
                aria-label="Buscar produto"
              />
            </label>

            {/* Botao grande: no balcao, ler o codigo e o caminho mais usado */}
            <Button onClick={() => setLendoCodigo(true)}>
              <IconBarcode size={18} />
              Ler código
            </Button>
          </div>

          {carregandoCatalogo ? (
            <SkeletonCartoes />
          ) : erroCatalogo !== null ? (
            <EmptyState
              title="Não deu para carregar o catálogo"
              description={erroCatalogo}
              action={
                <Button
                  variant="secondary"
                  onClick={() => {
                    setCarregandoCatalogo(true)
                    setErroCatalogo(null)
                    void buscarCatalogo(busca)
                  }}
                >
                  Tentar de novo
                </Button>
              }
            />
          ) : catalogo.length === 0 ? (
            busca.trim() === '' ? (
              <EmptyState
                title="Nenhum produto encontrado"
                description="Cadastre produtos para vender pelo balcão."
                mascote
              />
            ) : (
              <EmptyState
                title="Nenhum produto encontrado"
                description="Tente outro termo, ou leia o código de barras."
              />
            )
          ) : (
            <ul className={styles.catalogo}>
              {catalogo.map((p) => {
                /* O catalogo da api nao traz `estoqueMinimo`; sem ele o nivel
                   e so "tem ou nao tem". Mostrar um alerta de minimo inventado
                   seria pior que nao mostrar. */
                const nivel = p.estoque <= 0 ? 'zerado' : 'ok'
                const noCarrinho = itens.find((i) => i.produtoId === p.id)

                return (
                  <li key={p.id}>
                    <button
                      type="button"
                      className={`${styles.produto} ${noCarrinho ? styles.produtoNoCarrinho : ''}`}
                      onClick={() => adicionar(p.id)}
                    >
                      <span className={styles.produtoImagem} aria-hidden="true">
                        <FotoDoProduto fotoId={p.fotoId} icone={20} />
                      </span>

                      <span className={styles.produtoInfo}>
                        <strong>{p.descricao}</strong>
                        <span>{p.codigo}</span>
                      </span>

                      <span className={styles.produtoNumeros}>
                        <strong>{formatMoney(p.precoVenda)}</strong>
                        {nivel === 'zerado' ? (
                          <Badge tone="danger">Sem estoque</Badge>
                        ) : (
                          <span className={styles.produtoEstoque}>{p.estoque} un</span>
                        )}
                      </span>

                      {noCarrinho ? (
                        <span className={styles.produtoBadge}>{noCarrinho.quantidade}</span>
                      ) : null}
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </Card>

        {/* ============ Carrinho ============ */}
        <aside
          ref={gaveta}
          className={`${styles.carrinho} ${carrinhoAberto ? styles.carrinhoAberto : ''}`}
          tabIndex={-1}
        >
          <header className={styles.carrinhoCabecalho}>
            <h2 className={styles.carrinhoTitulo}>
              Carrinho
              {quantidadeTotal > 0 ? (
                <span className={styles.carrinhoContador}>{quantidadeTotal}</span>
              ) : null}
            </h2>
            <button
              type="button"
              className={styles.carrinhoFechar}
              onClick={() => setCarrinhoAberto(false)}
              aria-label="Fechar carrinho"
            >
              <IconClose size={18} />
            </button>
          </header>

          {itens.length === 0 ? (
            <div className={styles.carrinhoVazio}>
              <IconBox size={28} />
              <p>Nada no carrinho ainda</p>
              <span>Toque em um produto ou leia o código de barras.</span>
            </div>
          ) : (
            <ul className={styles.carrinhoItens}>
              {itens.map((i) => (
                <li key={i.produtoId} className={styles.itemCarrinho}>
                  <span className={styles.itemNome}>
                    <strong>{i.descricao}</strong>
                    <span>{formatMoney(i.precoUnitario)} un</span>
                    {i.quantidade > i.estoqueDisponivel ? (
                      <span className={styles.itemSemEstoque} role="status">
                        Estoque: {i.estoqueDisponivel} un.
                      </span>
                    ) : null}
                  </span>

                  <span className={styles.itemQuantidade}>
                    <button
                      type="button"
                      className={styles.qtdBotao}
                      onClick={() => alterarQuantidade(i.produtoId, i.quantidade - 1)}
                      aria-label={`Diminuir ${i.descricao}`}
                    >
                      −
                    </button>
                    <CampoDeQuantidade
                      quantidade={i.quantidade}
                      onQuantidade={(quantidade) => alterarQuantidade(i.produtoId, quantidade)}
                      rotulo={`Quantidade de ${i.descricao}`}
                    />
                    <button
                      type="button"
                      className={styles.qtdBotao}
                      onClick={() => alterarQuantidade(i.produtoId, i.quantidade + 1)}
                      aria-label={`Aumentar ${i.descricao}`}
                    >
                      +
                    </button>
                  </span>

                  <span className={styles.itemSubtotal}>{formatMoney(subtotalItem(i))}</span>

                  <button
                    type="button"
                    className={styles.itemExcluir}
                    onClick={() => alterarQuantidade(i.produtoId, 0)}
                    aria-label={`Remover ${i.descricao}`}
                  >
                    <IconTrash size={15} />
                  </button>
                </li>
              ))}
            </ul>
          )}

          {/* --- Resumo --- */}
          <div className={styles.resumo}>
            <div className={styles.resumoLinha}>
              <span>Subtotal</span>
              <span>{formatMoney(subtotal)}</span>
            </div>
            {abatimento > 0 ? (
              <div className={styles.resumoLinha}>
                <span>
                  Desconto
                  {desconto?.tipo === 'percentual' ? ` (${desconto.quantia}%)` : ''}
                </span>
                <span className={styles.resumoDesconto}>- {formatMoney(abatimento)}</span>
              </div>
            ) : null}
            <div className={`${styles.resumoLinha} ${styles.resumoTotal}`}>
              <span>Total</span>
              <strong>{formatMoney(total)}</strong>
            </div>
          </div>

          {/* --- Acoes --- */}
          <div className={styles.carrinhoAcoes}>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setDandoDesconto(true)}
              disabled={itens.length === 0}
            >
              Dar desconto
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void salvarComoOrcamento()}
              disabled={itens.length === 0 || salvandoOrcamento || buscandoCodigo}
            >
              {salvandoOrcamento ? 'Salvando...' : 'Salvar como orçamento'}
            </Button>
            <Button
              variant="danger"
              size="sm"
              onClick={() => setCancelando(true)}
              disabled={itens.length === 0 || buscandoCodigo}
            >
              Cancelar venda
            </Button>
          </div>

          <Button block onClick={finalizar} disabled={itens.length === 0 || buscandoCodigo}>
            {buscandoCodigo ? 'Buscando o código lido...' : `Finalizar · ${formatMoney(total)}`}
          </Button>

          <Button variant="ghost" block onClick={onVoltar} disabled={buscandoCodigo}>
            Trocar cliente
          </Button>
        </aside>
      </div>

      {/* Barra fixa no mobile para abrir o carrinho */}
      <button
        ref={barraDoCarrinho}
        type="button"
        className={styles.carrinhoBarra}
        onClick={() => setCarrinhoAberto(true)}
      >
        <span className={styles.carrinhoBarraContador}>{quantidadeTotal}</span>
        <span>Ver carrinho</span>
        <strong>{formatMoney(total)}</strong>
      </button>

      {lendoCodigo ? (
        <LeitorCodigoBarras onDetectar={lerCodigo} onClose={() => setLendoCodigo(false)} />
      ) : null}

      {dandoDesconto ? (
        <DialogoDesconto
          subtotal={subtotal}
          atual={desconto}
          onAplicar={(d) => {
            onDesconto(d)
            setDandoDesconto(false)
            setToast({
              msg: d ? 'Desconto aplicado.' : 'Desconto removido.',
              tone: 'success',
            })
          }}
          onCancelar={() => setDandoDesconto(false)}
        />
      ) : null}

      {cancelando ? (
        <ConfirmarDialog
          titulo="Cancelar a venda"
          descricao={
            podeTerEntrado
              ? 'O carrinho será esvaziado. A última tentativa de fechar ficou sem resposta e a venda pode ter sido gravada: confira em Vendas.'
              : 'O carrinho será esvaziado e o fluxo volta para a escolha do cliente. Nada é gravado.'
          }
          tom="perigo"
          rotuloConfirmar="Cancelar venda"
          detalhe={
            <div className={styles.cancelarDetalhe}>
              <strong>
                {quantidadeTotal} item(ns) · {formatMoney(total)}
              </strong>
              <span>{clienteNome}</span>
            </div>
          }
          onConfirmar={() => {
            setCancelando(false)
            onCancelar()
          }}
          onCancelar={() => setCancelando(false)}
        />
      ) : null}

      {confirmandoEstoque ? (
        <ConfirmarDialog
          titulo="Itens sem estoque suficiente"
          descricao="A quantidade passa do saldo registrado. Se a mercadoria está no balcão, você pode vender mesmo assim — o estoque fica negativo até a próxima entrada."
          rotuloConfirmar="Vender mesmo assim"
          detalhe={
            <ul className={styles.semEstoqueLista}>
              {semEstoque.map((i) => (
                <li key={i.produtoId}>
                  {i.descricao}: vendendo {i.quantidade}, estoque {i.estoqueDisponivel}
                </li>
              ))}
            </ul>
          }
          onConfirmar={() => {
            setConfirmandoEstoque(false)
            onAvancar()
          }}
          onCancelar={() => setConfirmandoEstoque(false)}
        />
      ) : null}

      {toast ? (
        <Toast message={toast.msg} tone={toast.tone} onClose={() => setToast(null)} />
      ) : null}
    </>
  )
}

/* ================================================================== *
 * Desconto
 * ================================================================== */

function DialogoDesconto({
  subtotal,
  atual,
  onAplicar,
  onCancelar,
}: {
  subtotal: number
  atual: Desconto | null
  onAplicar: (desconto: Desconto | null) => void
  onCancelar: () => void
}) {
  const painel = useRef<HTMLDivElement>(null)
  useDialogo(painel, onCancelar)
  const [tipo, setTipo] = useState<'percentual' | 'valor'>(atual?.tipo ?? 'percentual')
  const [quantia, setQuantia] = useState(atual ? String(atual.quantia).replace('.', ',') : '')
  /*
   * O total a cobrar, quando a pessoa o edita — QA: "10% de R$ 56,00 da R$ 50,40,
   * mas o cliente paga R$ 51,00". Editado, ele manda: o desconto vira o VALOR
   * que falta para chegar nele, e o percentual aparece so como referencia.
   */
  const [totalEditado, setTotalEditado] = useState<string | null>(null)

  const numero = reaisDoTexto(quantia)
  const pelaRegra = valorDesconto(subtotal, { tipo, quantia: numero })
  const totalDigitado = totalEditado === null ? null : reaisDoTexto(totalEditado)
  const abatimento =
    totalDigitado === null ? pelaRegra : Math.round((subtotal - totalDigitado) * 100) / 100
  const novoTotal = Math.round((subtotal - abatimento) * 100) / 100
  const percentualEquivalente = subtotal > 0 ? (abatimento / subtotal) * 100 : 0

  const invalido =
    totalDigitado !== null
      ? totalDigitado <= 0 || totalDigitado >= subtotal
      : numero <= 0 ||
        (tipo === 'percentual' && numero > 100) ||
        (tipo === 'valor' && numero > subtotal)

  function aplicar() {
    if (totalDigitado !== null) {
      onAplicar({ tipo: 'valor', quantia: abatimento })
      return
    }
    onAplicar({ tipo, quantia: numero })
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
        aria-labelledby="desconto"
      >
        <h2 id="desconto" className={styles.dialogTitulo}>
          Dar desconto
        </h2>

        <div className={styles.tipoToggle} role="group" aria-label="Tipo de desconto">
          <button
            type="button"
            className={`${styles.tipoBotao} ${tipo === 'percentual' ? styles.tipoAtivo : ''}`}
            onClick={() => setTipo('percentual')}
            aria-pressed={tipo === 'percentual'}
          >
            Percentual
          </button>
          <button
            type="button"
            className={`${styles.tipoBotao} ${tipo === 'valor' ? styles.tipoAtivo : ''}`}
            onClick={() => setTipo('valor')}
            aria-pressed={tipo === 'valor'}
          >
            Valor fixo
          </button>
        </div>

        <label className={styles.campo}>
          <span>{tipo === 'percentual' ? 'Percentual (%)' : 'Valor (R$)'}</span>
          <input
            className={`${styles.input} ${styles.inputGrande}`}
            value={quantia}
            onChange={(e) => {
              setQuantia(e.target.value)
              setTotalEditado(null)
            }}
            placeholder={tipo === 'percentual' ? '10' : '0,00'}
            inputMode="decimal"
            autoFocus
          />
        </label>

        <label className={styles.campo}>
          <span>Total a cobrar (R$) — pode ajustar</span>
          <input
            className={styles.input}
            aria-label="Total a cobrar"
            value={
              totalEditado ??
              (numero > 0 && !invalido ? novoTotal.toFixed(2).replace('.', ',') : '')
            }
            onChange={(e) => setTotalEditado(e.target.value)}
            placeholder={subtotal.toFixed(2).replace('.', ',')}
            inputMode="decimal"
          />
        </label>

        <div className={styles.descontoPrevia}>
          <div>
            <span>Desconto</span>
            <strong>
              {formatMoney(abatimento)}
              {totalDigitado !== null && abatimento > 0
                ? ` (${percentualEquivalente.toFixed(2).replace('.', ',')}%)`
                : ''}
            </strong>
          </div>
          <div>
            <span>Novo total</span>
            <strong>{formatMoney(novoTotal)}</strong>
          </div>
        </div>

        {totalDigitado !== null && (totalDigitado <= 0 || totalDigitado >= subtotal) ? (
          <p className={styles.erro} role="alert">
            O total com desconto precisa ficar entre R$ 0,01 e o subtotal ({formatMoney(subtotal)}).
          </p>
        ) : null}

        {tipo === 'percentual' && numero > 100 ? (
          <p className={styles.erro} role="alert">
            O desconto não pode passar de 100%.
          </p>
        ) : null}
        {tipo === 'valor' && numero > subtotal ? (
          <p className={styles.erro} role="alert">
            O desconto não pode passar do subtotal.
          </p>
        ) : null}

        <div className={styles.dialogAcoes}>
          {atual ? (
            <Button variant="secondary" onClick={() => onAplicar(null)}>
              Remover desconto
            </Button>
          ) : (
            <Button variant="secondary" onClick={onCancelar}>
              Cancelar
            </Button>
          )}
          <Button onClick={aplicar} disabled={invalido}>
            Aplicar
          </Button>
        </div>
      </div>
    </div>
  )
}

/**
 * A quantidade enquanto a pessoa digita — TRI-025.
 *
 * Vazio ou zero e o meio da digitacao, e nao "tire do carrinho": quem tira e a lixeira ou o
 * menos. Ao sair do campo sem numero, volta a quantidade que valia.
 */
function CampoDeQuantidade({
  quantidade,
  onQuantidade,
  rotulo,
}: {
  quantidade: number
  onQuantidade: (quantidade: number) => void
  rotulo: string
}) {
  const [rascunho, setRascunho] = useState<string | null>(null)

  return (
    <input
      className={styles.qtdInput}
      value={rascunho ?? quantidade}
      onChange={(e) => {
        const texto = e.target.value.replace(/\D/g, '')
        setRascunho(texto)
        if (Number(texto) > 0) onQuantidade(Number(texto))
      }}
      onBlur={() => setRascunho(null)}
      inputMode="numeric"
      aria-label={rotulo}
    />
  )
}
