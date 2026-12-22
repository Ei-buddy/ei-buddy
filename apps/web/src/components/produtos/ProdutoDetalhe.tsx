'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import {
  ajustarEstoque,
  buscarProduto,
  carregarMovimentos,
  type CausaDoMovimento,
  definirAtivo,
  type MovimentoDeEstoque,
  type ProdutoDaFicha,
} from '@/lib/catalogo-api'
import { atualizarProduto, calcularMargem, nivelEstoque } from '@/lib/produtos-api'
import { formatDate, formatMoney, formatPercent } from '@/lib/format'
import { centavosDoTexto, inteiroDoTexto } from '@/lib/valor'
import { Badge, Card, EmptyState, PageHeader, Stat } from '@/components/ui/UI'
import { Button, ButtonLink } from '@/components/ui/Button'
import Toast from '@/components/ui/Toast'
import { Spinner } from '@/components/auth/Fields'
import FotoDoProduto from '@/components/arquivos/FotoDoProduto'
import styles from './detalhe.module.css'

const emTexto = (reais: number) => reais.toFixed(2).replace('.', ',')

/**
 * O que cada causa quer dizer na tela.
 *
 * A trilha guarda a CAUSA (`sale`, `adjustment`), e nao entrada/saida: e o que
 * permite responder "quanto sumiu por divergencia este mes?" sem cruzar com
 * venda. A tela traduz para quem le, sem perder a distincao.
 */
const CAUSA: Record<CausaDoMovimento, string> = {
  adjustment: 'Ajuste de inventário',
  sale: 'Venda',
  sale_cancelled: 'Venda cancelada',
  sale_returned: 'Devolução',
  purchase: 'Entrada de mercadoria',
}

export default function ProdutoDetalhe({ produtoId }: { produtoId: string }) {
  const [produto, setProduto] = useState<ProdutoDaFicha | null>(null)
  const [movimentos, setMovimentos] = useState<MovimentoDeEstoque[]>([])
  const [carregando, setCarregando] = useState(true)
  const [erro, setErro] = useState<string | null>(null)

  const [novaQuantidade, setNovaQuantidade] = useState('')
  const [motivo, setMotivo] = useState('')
  const [ajustando, setAjustando] = useState(false)
  const [toast, setToast] = useState<{ msg: string; tone: 'success' | 'error' } | null>(null)
  const [mudandoSituacao, setMudandoSituacao] = useState(false)

  const [editDescricao, setEditDescricao] = useState('')
  const [editVenda, setEditVenda] = useState('')
  const [editCusto, setEditCusto] = useState('')
  const [salvandoFicha, setSalvandoFicha] = useState(false)

  const carregar = useCallback(async () => {
    /*
     * As duas chamadas em paralelo, e nao em sequencia: sao independentes, e
     * encadea-las somaria as duas latencias antes de a tela desenhar.
     */
    const [ficha, trilha] = await Promise.all([
      buscarProduto(produtoId),
      carregarMovimentos(produtoId),
    ])

    setCarregando(false)

    if (!ficha.ok) {
      setErro(ficha.erro)
      return
    }

    setErro(null)
    setProduto(ficha.dados)
    setNovaQuantidade(String(ficha.dados.estoque))
    setEditDescricao(ficha.dados.descricao)
    setEditVenda(emTexto(ficha.dados.precoVenda))
    setEditCusto(emTexto(ficha.dados.precoCusto))

    /*
     * A trilha falhar NAO derruba a ficha. O cadastro e o que se veio ver; o
     * historico e complemento, e uma tela em branco por causa dele esconderia
     * preco, custo e saldo, que chegaram bem.
     */
    setMovimentos(trilha.ok ? trilha.dados : [])
  }, [produtoId])

  useEffect(() => {
    /* `async` explicito: os `setState` vem todos depois do await, nunca
       sincronos no corpo do efeito. */
    void (async () => {
      await carregar()
    })()
  }, [carregar])

  async function confirmarAjuste() {
    if (produto === null) return

    const quantidade = inteiroDoTexto(novaQuantidade)
    if (quantidade === null) {
      setToast({ msg: 'Informe a quantidade contada, em unidades inteiras.', tone: 'error' })
      return
    }

    setAjustando(true)
    const r = await ajustarEstoque(produto.id, quantidade, motivo)
    setAjustando(false)

    if (!r.ok) {
      setToast({ msg: r.erro, tone: 'error' })
      return
    }

    setMotivo('')
    /*
     * O saldo novo vem da RESPOSTA (`saldoDepois`), e nao do que foi digitado.
     * Se uma venda tiver baixado uma unidade entre a contagem e o envio, o
     * numero certo e o que o servidor calculou — mostrar o digitado deixaria a
     * tela discordando do banco sem ninguem perceber.
     */
    setProduto({ ...produto, estoque: r.dados.saldoDepois })
    setNovaQuantidade(String(r.dados.saldoDepois))
    setMovimentos((atuais) => [r.dados, ...atuais])
    setToast({ msg: 'Ajuste registrado na trilha do produto.', tone: 'success' })
  }

  async function salvarFicha() {
    if (produto === null) return

    const descricao = editDescricao.trim()
    if (descricao.length < 2 || descricao.length > 200) {
      setToast({ msg: 'Descrição precisa ter entre 2 e 200 caracteres.', tone: 'error' })
      return
    }
    const [venda, custo] = [centavosDoTexto(editVenda), centavosDoTexto(editCusto)]
    if (venda === null || venda < 0 || custo === null || custo < 0) {
      setToast({ msg: 'Informe preço de venda e custo válidos.', tone: 'error' })
      return
    }

    const [precoVenda, precoCusto] = [venda / 100, custo / 100]
    setSalvandoFicha(true)
    const r = await atualizarProduto(produto.id, { descricao, precoVenda, precoCusto })
    setSalvandoFicha(false)

    if (!r.ok) {
      setToast({ msg: r.error, tone: 'error' })
      return
    }

    setProduto({ ...produto, descricao, precoVenda, precoCusto })
    setToast({ msg: 'Ficha atualizada.', tone: 'success' })
  }

  if (carregando) {
    return <PageHeader title="Carregando…" subtitle="Buscando a ficha do produto" />
  }

  if (produto === null) {
    return (
      <>
        <PageHeader title="Produto" />
        <Card>
          <EmptyState
            title="Não foi possível abrir a ficha"
            description={erro ?? 'Este produto não existe ou não é da sua loja.'}
            action={
              <ButtonLink href="/app/produtos" variant="secondary">
                Voltar ao catálogo
              </ButtonLink>
            }
          />
        </Card>
      </>
    )
  }

  const nivel = nivelEstoque(produto)
  const margem = calcularMargem(produto.precoCusto, produto.precoVenda)

  /* Reversivel e sem perda: por isso sem "tem certeza?" — NR-151. */
  async function alternarAtivo() {
    if (produto === null) return
    setMudandoSituacao(true)
    const r = await definirAtivo(produtoId, !produto.ativo)
    setMudandoSituacao(false)
    if (!r.ok) {
      setToast({ msg: r.erro, tone: 'error' })
      return
    }
    setToast({
      msg: produto.ativo
        ? 'Produto inativado. Ele sai do PDV, mas o histórico continua.'
        : 'Produto reativado. Ele volta ao PDV.',
      tone: 'success',
    })
    await carregar()
  }

  const entradas = movimentos.filter((m) => m.delta > 0).reduce((acc, m) => acc + m.delta, 0)
  const saidas = movimentos.filter((m) => m.delta < 0).reduce((acc, m) => acc - m.delta, 0)

  return (
    <>
      <PageHeader
        title={produto.descricao}
        subtitle={`${produto.codigo} · ${produto.unidade}`}
        actions={
          <>
            <ButtonLink href="/app/produtos" variant="secondary">
              Voltar ao catálogo
            </ButtonLink>
            {/* Preco, descricao e fiscais — RF-017. A quantidade segue no
                "Ajustar estoque" abaixo, que pede motivo. */}
            <Button
              variant={produto.ativo ? 'ghost' : 'secondary'}
              onClick={() => void alternarAtivo()}
              disabled={mudandoSituacao}
            >
              {produto.ativo ? 'Inativar' : 'Reativar'}
            </Button>
            <ButtonLink href={`/app/produtos/${produtoId}/editar`}>Editar</ButtonLink>
          </>
        }
      />

      {!produto.ativo ? (
        <p className={styles.avisoInativo} role="status">
          <Badge tone="neutral">Inativo</Badge> Este produto não aparece no PDV nem pode ser
          vendido. As vendas passadas continuam no histórico.
        </p>
      ) : null}

      <div className="statRow">
        <Stat
          label="Estoque atual"
          value={`${produto.estoque} ${produto.unidade}`}
          hint={`mínimo ${produto.estoqueMinimo} ${produto.unidade}`}
          tone={nivel === 'normal' ? 'positive' : 'warning'}
        />
        <Stat label="Preço de venda" value={formatMoney(produto.precoVenda)} />
        <Stat
          label="Margem"
          value={margem === null ? '—' : formatPercent(margem)}
          hint={`custo ${formatMoney(produto.precoCusto)}`}
        />
        <Stat
          label="Valor em estoque"
          value={formatMoney(produto.estoque * produto.precoCusto)}
          hint="pelo preço de custo"
        />
      </div>

      <div className={styles.grid}>
        {/* --- Ficha --- */}
        <Card title="Ficha do produto">
          {produto.fotoId !== null ? (
            <span className={styles.foto}>
              <FotoDoProduto fotoId={produto.fotoId} icone={40} />
            </span>
          ) : null}
          <div className={styles.ajusteCampos}>
            <label className={styles.ajusteCampo}>
              <span>Descrição</span>
              <input
                className={styles.ajusteInput}
                value={editDescricao}
                onChange={(e) => setEditDescricao(e.target.value)}
                maxLength={200}
              />
            </label>
            <label className={styles.ajusteCampo}>
              <span>Preço de venda (R$)</span>
              <input
                className={styles.ajusteInput}
                value={editVenda}
                onChange={(e) => setEditVenda(e.target.value)}
                inputMode="decimal"
              />
            </label>
            <label className={styles.ajusteCampo}>
              <span>Preço de custo (R$)</span>
              <input
                className={styles.ajusteInput}
                value={editCusto}
                onChange={(e) => setEditCusto(e.target.value)}
                inputMode="decimal"
              />
            </label>
            <Button onClick={salvarFicha} disabled={salvandoFicha}>
              {salvandoFicha ? (
                <>
                  <Spinner size={15} />
                  Salvando...
                </>
              ) : (
                'Salvar ficha'
              )}
            </Button>
          </div>

          <dl className={styles.ficha}>
            <div>
              <dt>Código interno</dt>
              <dd>{produto.codigo}</dd>
            </div>
            <div>
              <dt>Código de barras</dt>
              {/*
                Sem EAN e o caso NORMAL, e nao uma pendencia: granel, produto
                sem embalagem e etiqueta amassada usam o codigo interno. Por
                isso "—" e nao um aviso.
              */}
              <dd>{produto.ean ?? '—'}</dd>
            </div>
            <div>
              <dt>Unidade</dt>
              <dd>{produto.unidade}</dd>
            </div>
            <div>
              <dt>Categoria</dt>
              <dd>{produto.categoria ?? '—'}</dd>
            </div>
            <div>
              <dt>Fornecedor</dt>
              <dd>{produto.fornecedor ?? '—'}</dd>
            </div>
            <div>
              <dt>NCM</dt>
              <dd>{produto.ncm ?? '—'}</dd>
            </div>
            <div>
              <dt>CFOP</dt>
              <dd>{produto.cfop ?? '—'}</dd>
            </div>
            <div>
              <dt>CSOSN</dt>
              <dd>{produto.cst ?? '—'}</dd>
            </div>
            {/* So aparece no servico: mercadoria nao tem NBS (DEC-031). */}
            {produto.nbs !== null ? (
              <div>
                <dt>NBS (serviço)</dt>
                <dd>{produto.nbs}</dd>
              </div>
            ) : null}
            <div>
              <dt>Situação</dt>
              <dd>
                {nivel === 'esgotado' ? (
                  <Badge tone="danger">Esgotado</Badge>
                ) : nivel === 'baixo' ? (
                  <Badge tone="warning">Estoque baixo</Badge>
                ) : (
                  <Badge tone="success">Normal</Badge>
                )}
              </dd>
            </div>
          </dl>
        </Card>

        {/* --- Ajuste manual --- */}
        <Card title="Ajustar estoque">
          <p className={styles.ajusteNota}>
            Use para corrigir a quantidade após contagem, avaria ou perda. Informe o que existe de
            fato na prateleira — a diferença quem calcula é o sistema. O motivo fica registrado na
            trilha, e e o que permite entender depois por que o saldo mudou sem venda nem compra.
          </p>

          <div className={styles.ajusteCampos}>
            <label className={styles.ajusteCampo}>
              <span>Quantidade contada</span>
              <input
                className={styles.ajusteInput}
                value={novaQuantidade}
                onChange={(e) => setNovaQuantidade(e.target.value.replace(/\D/g, ''))}
                inputMode="numeric"
              />
            </label>

            <label className={styles.ajusteCampo}>
              <span>Motivo</span>
              <input
                className={styles.ajusteInput}
                value={motivo}
                onChange={(e) => setMotivo(e.target.value)}
                placeholder="Contagem de inventário"
              />
            </label>
          </div>

          <Button onClick={confirmarAjuste} disabled={ajustando}>
            {ajustando ? (
              <>
                <Spinner size={15} />
                Registrando...
              </>
            ) : (
              'Registrar ajuste'
            )}
          </Button>
        </Card>

        {/* --- Historico --- */}
        <Card title="Histórico de estoque" className={styles.largo}>
          {movimentos.length === 0 ? (
            <EmptyState
              title="Nenhuma movimentação ainda"
              description="Baixas por venda, devoluções e ajustes manuais aparecem aqui."
              mascote
            />
          ) : (
            <>
              <div className={styles.resumoMov}>
                <span>
                  Entradas <strong className={styles.entrada}>+{entradas}</strong>
                </span>
                <span>
                  Saídas <strong className={styles.saida}>-{saidas}</strong>
                </span>
                <span>
                  Saldo atual <strong>{produto.estoque}</strong>
                </span>
              </div>

              <ul className={styles.movimentos}>
                {movimentos.map((m) => (
                  <li key={m.id} className={styles.movimento}>
                    <span className={styles.movData}>{formatDate(m.quando)}</span>

                    <span className={styles.movPrincipal}>
                      <strong>{CAUSA[m.causa]}</strong>
                      {m.motivo ? <span>{m.motivo}</span> : null}
                      {/* O lancamento que originou o movimento — achado do QA. */}
                      {m.saleId !== null ? (
                        <Link href={`/app/vendas/${m.saleId}`} className={styles.movOrigem}>
                          {m.vendaNumero !== null ? `Venda nº ${m.vendaNumero}` : 'Abrir a venda'}
                        </Link>
                      ) : m.compraId !== null ? (
                        <Link href="/app/compras" className={styles.movOrigem}>
                          Compra de {m.compraFornecedor ?? 'fornecedor'}
                          {m.compraNota ? ` · NF ${m.compraNota}` : ''}
                        </Link>
                      ) : null}
                    </span>

                    <span
                      className={`${styles.movQuantidade} ${
                        m.causa === 'adjustment'
                          ? styles.ajuste
                          : m.delta > 0
                            ? styles.entrada
                            : styles.saida
                      }`}
                    >
                      {m.delta > 0 ? '+' : ''}
                      {m.delta}
                    </span>

                    <span className={styles.movSaldo}>saldo {m.saldoDepois}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Card>
      </div>

      {toast ? (
        <Toast message={toast.msg} tone={toast.tone} onClose={() => setToast(null)} />
      ) : null}
    </>
  )
}
