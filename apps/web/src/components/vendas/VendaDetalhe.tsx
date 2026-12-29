'use client'

import { CONTINGENCY_NOTICE } from '@na-regua/contracts/contingency-notice'
import { rotuloDaNota } from '@/lib/ambiente-fiscal'
import { useRouter } from 'next/navigation'
import { useState } from 'react'
import {
  cancelarNota,
  devolverItens,
  baixarXmlDaNota,
  estadoDaNota,
  estornarVenda,
  FORMAS,
  type VendaDoHistorico,
} from '@/lib/vendas-api'
import { formatMoney } from '@/lib/format'
import { useLocalDateTime } from '@/lib/use-local-date-time'
import { Badge, Card, PageHeader, Stat } from '@/components/ui/UI'
import { Button, ButtonLink } from '@/components/ui/Button'
import Toast from '@/components/ui/Toast'
import ConfirmarDialog from '@/components/app/ConfirmarDialog'
import AvisoDeHomologacao from './AvisoDeHomologacao'
import EmitirNfce from './EmitirNfce'
import NfseDaVenda from './NfseDaVenda'
import styles from './vendas.module.css'
import { quantos } from '@/lib/plural'

export default function VendaDetalhe({ venda }: { venda: VendaDoHistorico }) {
  const router = useRouter()
  const soldAt = useLocalDateTime(venda.data)
  const [status, setStatus] = useState(venda.status)
  const [estornando, setEstornando] = useState(false)
  const [processando, setProcessando] = useState(false)
  const [motivo, setMotivo] = useState('')
  const [toast, setToast] = useState<{ msg: string; tone: 'success' | 'error' } | null>(null)

  /* O PDF da nota (DANFE) — NR-169. O link vem da consulta da nota, que e a
     mesma do PDV; em contingencia ainda nao ha PDF. */
  async function abrirPdfDaNota() {
    const nota = await estadoDaNota(venda.id)
    if (nota?.status === 'authorized' && nota.danfeUrl) {
      window.open(nota.danfeUrl, '_blank', 'noopener,noreferrer')
      return
    }
    setToast({ msg: 'O PDF desta nota ainda não está disponível.', tone: 'error' })
  }

  async function baixarXml() {
    const r = await baixarXmlDaNota(venda.id, 'nota')
    if (!r.ok) setToast({ msg: r.erro, tone: 'error' })
  }
  const [itens, setItens] = useState(venda.itens)
  const [devolvidoValor, setDevolvidoValor] = useState(venda.devolvidoValor)
  const [devolvendo, setDevolvendo] = useState(false)
  /* Quantidade a devolver por linha, pelo indice da linha. */
  const [aDevolver, setADevolver] = useState<Record<number, number>>({})
  const [motivoDevolucao, setMotivoDevolucao] = useState('')
  /* A nota valida trava estorno e devolucao (RF-050): cancelar a nota e o
     passo antes, e quando ele acontece a tela libera os dois. */
  const [nota, setNota] = useState(
    venda.notaNumero === null
      ? null
      : {
          numero: venda.notaNumero,
          chave: venda.notaChave ?? '',
          ambiente: venda.notaAmbiente,
          isInContingency: venda.isNotaInContingency,
        },
  )
  /* O estorno recusado pode ter parado os envios da nota: muda, e ela e
     consultada de novo — TRI-038. */
  const [estornosRecusados, setEstornosRecusados] = useState(0)
  const [cancelandoNota, setCancelandoNota] = useState(false)
  const [justificativa, setJustificativa] = useState('')

  /* Cancelada, devolvida ou devolvida em parte: nos tres o dinheiro nao ficou
     inteiro, e o destaque verde do liquido deixa de fazer sentido. */
  const estornada = status === 'cancelled' || status === 'returned'
  const totalItens = itens.reduce((acc, i) => acc + i.quantidade - i.devolvido, 0)

  /* Devolvivel: tem produto e ainda sobra unidade. Item avulso nao volta ao
     estoque por produto, entao fica de fora. */
  const devolviveis = itens
    .map((i, idx) => ({ ...i, idx, resta: i.quantidade - i.devolvido }))
    .filter((i) => i.produtoId !== null && i.resta > 0)

  /* O liquido vem do servidor ja sem imposto e sem tarifa de cartao. Tirar a
     tarifa de novo aqui a contava duas vezes. */
  const subtotal = venda.bruto
  const valorLiquido = venda.liquido

  async function confirmarEstorno() {
    /* O servidor exige o motivo (fica no historico da venda). Recusar aqui
       evita a ida e volta so para ouvir isso. */
    if (motivo.trim().length < 3) {
      setToast({ msg: 'Diga o motivo do estorno.', tone: 'error' })
      return
    }

    setProcessando(true)
    const r = await estornarVenda(venda.id, motivo)
    setProcessando(false)

    if (!r.ok) {
      setEstornando(false)
      setEstornosRecusados((n) => n + 1)
      setToast({ msg: r.error, tone: 'error' })
      return
    }

    setEstornando(false)
    setStatus('cancelled')
    setToast({
      msg: `Venda estornada. ${quantos(totalItens, 'item devolvido', 'itens devolvidos')} ao estoque.`,
      tone: 'success',
    })
  }

  async function confirmarDevolucao() {
    if (motivoDevolucao.trim().length < 3) {
      setToast({ msg: 'Diga o motivo da devolução.', tone: 'error' })
      return
    }
    const escolhidos = devolviveis
      .filter((i) => (aDevolver[i.idx] ?? 0) > 0)
      .map((i) => ({ produtoId: i.produtoId!, quantidade: aDevolver[i.idx]!, idx: i.idx }))
    if (escolhidos.length === 0) {
      setToast({ msg: 'Escolha a quantidade de ao menos um item.', tone: 'error' })
      return
    }

    setProcessando(true)
    const r = await devolverItens(venda.id, motivoDevolucao, escolhidos)
    setProcessando(false)

    if (!r.ok) {
      setEstornosRecusados((n) => n + 1)
      setToast({ msg: r.error, tone: 'error' })
      return
    }

    setItens((atual) =>
      atual.map((i, idx) => {
        const q = escolhidos.find((e) => e.idx === idx)?.quantidade ?? 0
        return q > 0 ? { ...i, devolvido: i.devolvido + q } : i
      }),
    )
    setDevolvidoValor((v) => v + r.dados.devolvido)
    if (r.dados.venda === 'returned') setStatus('returned')
    setDevolvendo(false)
    setADevolver({})
    setMotivoDevolucao('')
    setToast({
      /* O que o operador precisa saber AGORA: quanto entregar na mao. */
      msg:
        r.dados.entregarAoCliente > 0
          ? `Devolução registrada. Entregue ${formatMoney(r.dados.entregarAoCliente)} ao cliente.`
          : `Devolução registrada. ${formatMoney(r.dados.deixaDeReceber)} deixam de ser cobrados.`,
      tone: 'success',
    })
  }

  async function confirmarCancelamentoDaNota() {
    if (justificativa.trim().length < 15) {
      setToast({ msg: 'A justificativa precisa de ao menos 15 caracteres.', tone: 'error' })
      return
    }
    setProcessando(true)
    const r = await cancelarNota(venda.id, justificativa)
    setProcessando(false)

    setCancelandoNota(false)

    /* Recusada, ou sem resposta: a nota pode ja estar cancelada, por outra aba ou
       por um pedido cuja resposta se perdeu — TRI-042. */
    if (!r.ok && (await estadoDaNota(venda.id))?.status !== 'cancelled') {
      setToast({ msg: r.error, tone: 'error' })
      return
    }
    setJustificativa('')
    setNota(null)
    setToast({
      msg: `${r.ok ? 'Nota cancelada na SEFAZ.' : 'Esta nota já está cancelada na SEFAZ.'} Agora a venda pode ser estornada ou devolvida.`,
      tone: 'success',
    })
    /* O imposto da venda era o da nota: o topo recarrega. */
    router.refresh()
  }

  return (
    <>
      <PageHeader
        title={`Venda #${venda.numero}`}
        subtitle={`${venda.clienteNome ?? 'Venda de balcão'} · ${soldAt}`}
        actions={
          <>
            <ButtonLink href="/app/vendas" variant="secondary">
              Voltar
            </ButtonLink>
            {/* Recibo nao fiscal para imprimir ou mandar — NR-154. */}
            <ButtonLink href={`/app/vendas/${venda.id}/comprovante`} variant="secondary">
              Comprovante
            </ButtonLink>
            {!estornada && devolviveis.length > 0 ? (
              <Button variant="secondary" onClick={() => setDevolvendo(true)}>
                Devolver itens
              </Button>
            ) : null}
            {!estornada ? (
              <Button variant="danger" onClick={() => setEstornando(true)}>
                Estornar venda
              </Button>
            ) : null}
          </>
        }
      />

      {estornada ? (
        <div className={styles.estornadaAviso} role="status">
          <strong>Esta venda foi estornada.</strong>
          <span>Os itens voltaram ao estoque e o título em contas a receber foi revertido.</span>
        </div>
      ) : devolvidoValor > 0 ? (
        <div className={styles.estornadaAviso} role="status">
          <strong>Devolução parcial: {formatMoney(devolvidoValor)} devolvidos ao cliente.</strong>
          <span>Os itens devolvidos voltaram ao estoque.</span>
        </div>
      ) : null}

      <div className="statRow">
        <Stat label="Total" value={formatMoney(venda.total)} hint={`${totalItens} item(ns)`} />
        <Stat
          label="Valor líquido"
          value={formatMoney(valorLiquido)}
          hint="sem imposto e taxa de cartão"
          tone={estornada ? 'warning' : 'positive'}
        />
        <Stat
          label="Imposto"
          value={formatMoney(venda.imposto)}
          hint={venda.imposto > 0 ? 'da nota emitida' : 'só com nota emitida'}
        />
      </div>

      <div className={styles.detalheGrid}>
        {/* --- Itens --- */}
        <Card title="Itens" className={styles.detalheLargo}>
          <ul className={styles.itensDetalhe}>
            {itens.map((i, idx) => (
              <li key={idx} className={styles.itemDetalhe}>
                <span className={styles.itemDetalheQtd}>{i.quantidade}×</span>
                <span className={styles.itemDetalheNome}>
                  {i.descricao}
                  {i.devolvido > 0 ? (
                    <>
                      {' '}
                      <Badge tone="warning">{quantos(i.devolvido, 'devolvido')}</Badge>
                    </>
                  ) : null}
                </span>
                <span className={styles.itemDetalheUnit}>{formatMoney(i.precoUnitario)}</span>
                <span className={styles.itemDetalheSub}>
                  {formatMoney(i.precoUnitario * i.quantidade)}
                </span>
              </li>
            ))}
          </ul>

          <div className={styles.resumo}>
            <div className={styles.resumoLinha}>
              <span>Subtotal</span>
              <span>{formatMoney(subtotal)}</span>
            </div>
            {venda.desconto > 0 ? (
              <div className={styles.resumoLinha}>
                <span>Desconto</span>
                <span className={styles.resumoDesconto}>- {formatMoney(venda.desconto)}</span>
              </div>
            ) : null}
            <div className={`${styles.resumoLinha} ${styles.resumoTotal}`}>
              <span>Total</span>
              <strong>{formatMoney(venda.total)}</strong>
            </div>
          </div>
        </Card>

        {/* --- Pagamento --- */}
        <Card title="Pagamento">
          <ul className={styles.pagamentosDetalhe}>
            {venda.pagamentos.map((p, idx) => {
              const f = FORMAS.find((x) => x.valor === p.forma)
              return (
                <li key={idx} className={styles.pagamentoDetalhe}>
                  <span>
                    <strong>
                      {f?.rotulo ?? p.forma}
                      {p.parcelas !== null && p.parcelas > 1 ? ` · ${p.parcelas}x` : ''}
                    </strong>
                  </span>
                  <strong>{formatMoney(p.valor)}</strong>
                </li>
              )
            })}
          </ul>
        </Card>

        {/* --- Documentos fiscais --- */}
        <Card title="Documentos fiscais">
          {nota !== null ? (
            <div className={styles.notaDetalhe}>
              {/* A NFC-e e da mercadoria; os servicos saem na NFS-e, logo
                  abaixo (NR-242). */}
              <Badge tone={nota.ambiente === 'homologacao' ? 'warning' : 'info'}>
                {rotuloDaNota('NFC-e', nota.ambiente)}
              </Badge>
              <strong>Número {nota.numero}</strong>
              {nota.chave !== '' ? <span className={styles.notaChave}>{nota.chave}</span> : null}
              <Button variant="secondary" size="sm" onClick={() => void abrirPdfDaNota()}>
                Baixar PDF
              </Button>
              {/* O XML e o documento fiscal: e o que o contador pede — NR-267. */}
              <Button variant="ghost" size="sm" onClick={() => void baixarXml()}>
                Baixar XML
              </Button>
              {!estornada ? (
                <Button variant="secondary" size="sm" onClick={() => setCancelandoNota(true)}>
                  Cancelar nota
                </Button>
              ) : null}
              {nota.isInContingency ? (
                <p className={styles.homologacao} role="note">
                  <strong>Em contingência.</strong> {CONTINGENCY_NOTICE}
                </p>
              ) : null}
              <AvisoDeHomologacao ambiente={nota.ambiente} />
            </div>
          ) : (
            <EmitirNfce
              key={estornosRecusados}
              vendaId={venda.id}
              isSaleReversed={estornada}
              onEmitida={(n) => {
                setNota(n)
                /* O imposto da venda nasce com a nota: o topo recarrega. */
                router.refresh()
              }}
              onBaixarXml={() => void baixarXml()}
            />
          )}
          <NfseDaVenda vendaId={venda.id} podeCancelar={!estornada} />
        </Card>
      </div>

      {estornando ? (
        <ConfirmarDialog
          titulo="Estornar a venda"
          descricao="Os itens voltam ao estoque e o título em contas a receber é revertido. A venda continua no histórico, marcada como estornada, com o motivo."
          tom="perigo"
          rotuloConfirmar="Estornar"
          processando={processando}
          detalhe={
            <div className={styles.estornoDetalhe}>
              <strong>
                Venda #{venda.numero} · {formatMoney(venda.total)}
              </strong>
              <span>
                {venda.clienteNome ?? 'Venda de balcão'} · {totalItens} item(ns)
              </span>
              <label className={styles.estornoMotivo}>
                Motivo do estorno
                <input
                  value={motivo}
                  onChange={(e) => setMotivo(e.target.value)}
                  placeholder="Cliente desistiu, item com defeito..."
                  maxLength={280}
                  autoFocus
                />
              </label>
            </div>
          }
          onConfirmar={confirmarEstorno}
          onCancelar={() => setEstornando(false)}
        />
      ) : null}

      {devolvendo ? (
        <ConfirmarDialog
          titulo="Devolver itens"
          descricao="Escolha o que o cliente trouxe de volta. Os itens voltam ao estoque, e a parte deles no que o cliente pagou, já com o desconto da venda, sai primeiro do que ainda estava em aberto; o resto é entregue a ele."
          rotuloConfirmar="Devolver"
          processando={processando}
          detalhe={
            <div className={styles.estornoDetalhe}>
              {devolviveis.map((i) => (
                <label key={i.idx} className={styles.estornoMotivo}>
                  {i.descricao} — até {i.resta}
                  <input
                    type="number"
                    min={0}
                    max={i.resta}
                    value={aDevolver[i.idx] ?? 0}
                    onChange={(e) => {
                      const n = Math.max(
                        0,
                        Math.min(i.resta, Math.floor(Number(e.target.value) || 0)),
                      )
                      setADevolver((a) => ({ ...a, [i.idx]: n }))
                    }}
                  />
                </label>
              ))}
              <label className={styles.estornoMotivo}>
                Motivo da devolução
                <input
                  value={motivoDevolucao}
                  onChange={(e) => setMotivoDevolucao(e.target.value)}
                  placeholder="Item com defeito, tamanho errado..."
                  maxLength={280}
                />
              </label>
            </div>
          }
          onConfirmar={confirmarDevolucao}
          onCancelar={() => setDevolvendo(false)}
        />
      ) : null}

      {cancelandoNota ? (
        <ConfirmarDialog
          titulo="Cancelar a nota fiscal"
          descricao="A NFC-e é cancelada na SEFAZ. Só vale até 30 minutos depois da autorização; fora disso, o caminho é uma nota de devolução feita pelo contador. Depois de cancelar, a venda pode ser estornada ou devolvida."
          tom="perigo"
          rotuloConfirmar="Cancelar nota"
          processando={processando}
          detalhe={
            <div className={styles.estornoDetalhe}>
              <strong>NFC-e número {nota?.numero}</strong>
              <label className={styles.estornoMotivo}>
                Justificativa (mínimo 15 caracteres)
                <input
                  value={justificativa}
                  onChange={(e) => setJustificativa(e.target.value)}
                  placeholder="Venda registrada com o valor errado"
                  maxLength={255}
                  autoFocus
                />
              </label>
            </div>
          }
          onConfirmar={confirmarCancelamentoDaNota}
          onCancelar={() => setCancelandoNota(false)}
        />
      ) : null}

      {toast ? (
        <Toast message={toast.msg} tone={toast.tone} onClose={() => setToast(null)} />
      ) : null}
    </>
  )
}
