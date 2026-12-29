'use client'

import { useMemo, useRef, useState } from 'react'
import { FORMAS, taxaDoPagamento, valorLiquido, type Pagamento } from '@/lib/vendas-api'
import type { FormaPagamento } from '@/lib/types'
import { formatMoney } from '@/lib/format'
import { Badge, Card } from '@/components/ui/UI'
import { Button } from '@/components/ui/Button'
import Toast from '@/components/ui/Toast'
import { Spinner } from '@/components/auth/Fields'
import { IconCheck, IconTrash } from '@/components/Icons'
import styles from './vendas.module.css'
import { novoId } from '@/lib/id'
import { reaisDoTexto } from '@/lib/valor'
import { parcelasOferecidas, rotuloDaTaxa, taxaDaForma } from '@/lib/taxas-api'
import { useTaxasDaLoja } from '@/lib/use-taxas-da-loja'

/* No balcao, "carteira" e o fiado: e assim que o lojista chama, e o app ja
   mostra "Fiado" no mesmo botao. */
const rotuloNoPdv = (f: { valor: FormaPagamento; rotulo: string }) =>
  f.valor === 'carteira' ? 'Fiado' : f.rotulo

export default function EtapaPagamento({
  total,
  temCliente,
  pagamentos,
  onPagamentos,
  onVoltar,
  onConcluir,
  fechando,
}: {
  total: number
  /** Fiado e divida de alguem: sem cliente identificado, nao se lanca — RF-033. */
  temCliente: boolean
  pagamentos: Pagamento[]
  onPagamentos: (pagamentos: Pagamento[]) => void
  onVoltar: () => void
  onConcluir: () => void
  fechando: boolean
}) {
  const [forma, setForma] = useState<FormaPagamento>('dinheiro')
  const [valorParcial, setValorParcial] = useState('')
  const [parcelas, setParcelas] = useState(1)
  const [toast, setToast] = useState<{ msg: string; tone: 'success' | 'error' } | null>(null)
  const formasRef = useRef<HTMLDivElement>(null)
  /*
   * Depois de uma parte, o campo fica vazio, e vazio quer dizer "tudo o que
   * falta": o segundo toque quitava a venda com dinheiro que nao entrou —
   * TRI-026. Por isso o resto so se lanca depois de a pessoa escolher a forma.
   * E estado, e nao relogio: vale para o toque lento e para o Enter segurado.
   * Ja comeca assim quando se volta do carrinho com uma parte lancada.
   */
  const [mustPickMethod, setMustPickMethod] = useState(pagamentos.length > 0)
  const remainderRef = useRef<HTMLParagraphElement>(null)
  const settledRef = useRef<HTMLDivElement>(null)
  /* A tabela da loja (DEC-027): a mesma que o servidor usa no fechamento. */
  const tabela = useTaxasDaLoja()
  const maxParcelas = parcelasOferecidas(tabela)
  /* A tabela pode chegar depois da escolha, e a loja parcelar em menos vezes. */
  const parcelasValidas = Math.min(parcelas, maxParcelas)

  const confirmado = pagamentos
    .filter((p) => p.status === 'confirmado')
    .reduce((acc, p) => acc + p.valor, 0)

  /* Em centavos: a folga de "um centavo" liberava a venda que o servidor recusa — TRI-019. */
  const restante = Math.max(0, Math.round((total - confirmado) * 100) / 100)
  const quitado = restante === 0
  /* Sem nada recebido nao ha "resto": remover tudo volta ao comeco. */
  const isAwaitingMethod = mustPickMethod && confirmado > 0 && !quitado
  /* So dinheiro vira troco (RF-035): o cliente da R$ 50 numa compra de R$ 30.
     O servidor abate o troco do pagamento em dinheiro, e o comprovante mostra
     recebido e troco. A mais no cartao e erro de digitacao, e e recusado. */
  const troco = Math.max(0, Math.round((confirmado - total) * 100) / 100)
  const liquido = valorLiquido(pagamentos, tabela)
  const taxaTotal = pagamentos
    .filter((p) => p.status === 'confirmado')
    .reduce((acc, p) => acc + taxaDoPagamento(p, tabela), 0)

  const formaAtual = useMemo(() => FORMAS.find((f) => f.valor === forma)!, [forma])

  /* ---------------------------------------------------------------- *
   * Lancar pagamento
   * ---------------------------------------------------------------- */

  function lancar() {
    if (forma === 'carteira' && !temCliente) {
      setToast({
        msg: 'Venda no fiado precisa de cliente. Volte ao início e escolha o cliente.',
        tone: 'error',
      })
      return
    }
    const valor = valorParcial.trim() ? reaisDoTexto(valorParcial) : restante

    if (valor <= 0) {
      setToast({ msg: 'Informe um valor maior que zero.', tone: 'error' })
      return
    }
    if (valor > restante && forma !== 'dinheiro') {
      setToast({
        msg: 'O valor é maior que o restante a pagar. Só pagamento em dinheiro pode ter troco.',
        tone: 'error',
      })
      return
    }
    const trocoDeste =
      forma === 'dinheiro' ? Math.max(0, Math.round((valor - restante) * 100) / 100) : 0

    const novo: Pagamento = {
      id: novoId(),
      forma,
      valor,
      status: 'confirmado',
      ...(forma === 'credito' && parcelasValidas > 1 ? { parcelas: parcelasValidas } : {}),
    }

    onPagamentos([...pagamentos, novo])
    setValorParcial('')
    setParcelas(1)
    setMustPickMethod(true)
    /* O botao tocado se desliga ou some: o foco vai para o que diz o proximo
       passo, que nao e acionavel — Enter ainda segurado nao faz nada ali. */
    requestAnimationFrame(() => (remainderRef.current ?? settledRef.current)?.focus())

    setToast({
      msg:
        trocoDeste > 0
          ? `Dinheiro: ${formatMoney(valor)} recebido. Troco: ${formatMoney(trocoDeste)}.`
          : forma === 'carteira'
            ? `Fiado: ${formatMoney(valor)} fica em aberto no contas a receber.`
            : `${formaAtual.rotulo}${novo.parcelas ? ` em ${novo.parcelas}x` : ''}: ${formatMoney(valor)} recebido.`,
      tone: 'success',
    })
  }

  function remover(id: string) {
    onPagamentos(pagamentos.filter((p) => p.id !== id))
  }

  /**
   * Corrigir a forma de um pagamento ja lancado — achado do QA ("poder
   * corrigir a forma de pagamento selecionada"). Dinheiro, cartao e fiado
   * entravam confirmados e TRAVADOS: a linha nao tinha nem a lixeira, e a
   * venda quitada escondia o lancador. Corrigir tira a linha e devolve forma,
   * valor e parcelas ao lancador, para trocar a forma e confirmar de novo.
   */
  function corrigir(p: Pagamento) {
    const restanteDepois = Math.max(0, total - (confirmado - p.valor))
    onPagamentos(pagamentos.filter((x) => x.id !== p.id))
    setForma(p.forma)
    setMustPickMethod(false)
    setValorParcial(Math.min(p.valor, restanteDepois).toFixed(2).replace('.', ','))
    setParcelas(p.parcelas ?? 1)
    setToast({
      msg: `${rotuloNoPdv(FORMAS.find((f) => f.valor === p.forma)!)} de ${formatMoney(p.valor)} voltou para o lançamento. Escolha a forma certa e confirme.`,
      tone: 'success',
    })
    requestAnimationFrame(() =>
      formasRef.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus(),
    )
  }

  return (
    <>
      <div className={styles.pagamentoGrid}>
        {/* ============ Formas ============ */}
        <Card title="Como o cliente vai pagar">
          {isAwaitingMethod ? (
            <p ref={remainderRef} tabIndex={-1} className={`${styles.aviso} ${styles.remainder}`}>
              Falta {formatMoney(restante)}. Escolha a forma de pagamento do restante.
            </p>
          ) : null}

          <div
            ref={formasRef}
            className={styles.formas}
            role="group"
            aria-label="Forma de pagamento"
          >
            {FORMAS.map((f) => {
              const isChosen = forma === f.valor && !isAwaitingMethod
              return (
                <button
                  key={f.valor}
                  type="button"
                  className={`${styles.formaBotao} ${isChosen ? styles.formaAtiva : ''}`}
                  onClick={() => {
                    setForma(f.valor)
                    setMustPickMethod(false)
                  }}
                  aria-pressed={isChosen}
                  disabled={quitado}
                >
                  <strong>{rotuloNoPdv(f)}</strong>
                  {f.valor === 'carteira' && !temCliente ? (
                    <span>precisa de cliente</span>
                  ) : (
                    <span>{rotuloDaTaxa(taxaDaForma(tabela, f.valor))}</span>
                  )}
                </button>
              )
            })}
          </div>

          {!quitado ? (
            <>
              <label className={styles.campo}>
                <span>
                  {forma === 'dinheiro'
                    ? `Valor recebido — deixe em branco para pagar tudo (${formatMoney(restante)}). Se o cliente der mais, o troco aparece no resumo.`
                    : `Valor — deixe em branco para pagar tudo (${formatMoney(restante)}). Para dividir, lance uma parte e depois escolha outra forma.`}
                </span>
                <input
                  className={`${styles.input} ${styles.inputGrande}`}
                  value={valorParcial}
                  onChange={(e) => setValorParcial(e.target.value)}
                  placeholder={formatMoney(restante)}
                  inputMode="decimal"
                />
              </label>

              {forma === 'credito' ? (
                <label className={styles.campo}>
                  <span>Parcelas</span>
                  <select
                    className={styles.input}
                    value={parcelasValidas}
                    onChange={(e) => setParcelas(Number(e.target.value))}
                  >
                    {Array.from({ length: maxParcelas }, (_, i) => i + 1).map((n) => (
                      <option key={n} value={n}>
                        {n === 1 ? 'À vista (1x)' : `${n}x`} —{' '}
                        {rotuloDaTaxa(taxaDaForma(tabela, 'credito', n))}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}

              <Button block onClick={lancar} disabled={isAwaitingMethod}>
                {isAwaitingMethod
                  ? 'Escolha a forma do restante'
                  : forma === 'carteira'
                    ? 'Lançar no fiado'
                    : `Confirmar recebimento em ${formaAtual.rotulo}`}
              </Button>

              {forma === 'carteira' ? (
                <p className={styles.aviso}>
                  {temCliente
                    ? 'Fica em aberto no contas a receber do cliente e soma no saldo de fiado dele. O cadastro do cliente precisa ter limite de fiado.'
                    : 'Fiado é dívida de alguém: volte ao início e escolha o cliente para vender no fiado.'}
                </p>
              ) : null}
            </>
          ) : (
            <div ref={settledRef} tabIndex={-1} className={styles.quitado}>
              <IconCheck size={22} />
              <strong>Pagamento completo</strong>
              <span>Siga para a nota fiscal.</span>
            </div>
          )}
        </Card>

        {/* ============ Resumo ============ */}
        <Card title="Resumo do pagamento">
          <div className={styles.pagamentoResumo}>
            <div className={styles.resumoLinha}>
              <span>Total da venda</span>
              <strong>{formatMoney(total)}</strong>
            </div>
            <div className={styles.resumoLinha}>
              <span>Recebido</span>
              <span>{formatMoney(confirmado)}</span>
            </div>
            <div className={`${styles.resumoLinha} ${styles.resumoTotal}`}>
              <span>Falta</span>
              <strong className={quitado ? styles.faltaZero : undefined}>
                {formatMoney(restante)}
              </strong>
            </div>
            {troco > 0 ? (
              <div className={`${styles.resumoLinha} ${styles.resumoTotal}`}>
                <span>Troco</span>
                <strong>{formatMoney(troco)}</strong>
              </div>
            ) : null}
          </div>

          {pagamentos.length > 0 ? (
            <ul className={styles.pagamentos}>
              {pagamentos.map((p) => {
                const f = FORMAS.find((x) => x.valor === p.forma)!
                return (
                  <li key={p.id} className={styles.pagamento}>
                    <span className={styles.pagamentoPrincipal}>
                      <strong>
                        {rotuloNoPdv(f)}
                        {p.parcelas ? ` · ${p.parcelas}x` : ''}
                      </strong>
                      {taxaDoPagamento(p, tabela) > 0 ? (
                        <span>taxa {formatMoney(taxaDoPagamento(p, tabela))}</span>
                      ) : null}
                    </span>

                    <Badge tone="success">Confirmado</Badge>

                    <span className={styles.pagamentoValor}>{formatMoney(p.valor)}</span>

                    <span className={styles.pagamentoAcoes}>
                      <button
                        type="button"
                        className={styles.pagamentoBotao}
                        onClick={() => corrigir(p)}
                        aria-label={`Corrigir ${rotuloNoPdv(f)} de ${formatMoney(p.valor)}`}
                      >
                        Corrigir
                      </button>
                      <button
                        type="button"
                        className={styles.pagamentoExcluir}
                        onClick={() => remover(p.id)}
                        aria-label="Remover pagamento"
                      >
                        <IconTrash size={14} />
                      </button>
                    </span>
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className={styles.pagamentoVazio}>Nenhum pagamento lançado ainda.</p>
          )}

          {taxaTotal > 0 ? (
            <div className={styles.liquidoBox}>
              <span>
                Entra em contas a receber
                <small>já descontada a taxa de {formatMoney(taxaTotal)}</small>
              </span>
              <strong>{formatMoney(liquido)}</strong>
            </div>
          ) : null}

          <div className={styles.pagamentoNavegacao}>
            <Button variant="secondary" onClick={onVoltar} disabled={fechando}>
              Voltar ao carrinho
            </Button>
            <Button onClick={onConcluir} disabled={!quitado || fechando}>
              {fechando ? (
                <>
                  <Spinner size={15} />
                  Fechando...
                </>
              ) : (
                'Fechar venda'
              )}
            </Button>
          </div>
        </Card>
      </div>

      {toast ? (
        <Toast message={toast.msg} tone={toast.tone} onClose={() => setToast(null)} />
      ) : null}
    </>
  )
}
