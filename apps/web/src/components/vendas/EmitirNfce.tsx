'use client'

import { useEffect, useState } from 'react'
import {
  describeNfce,
  emitirNfce,
  estadoDaNota,
  paraNfceEmitida,
  prontidaoFiscal,
  type NfceEmitida,
  type NfceView,
} from '@/lib/vendas-api'
import { Badge } from '@/components/ui/UI'
import { Button } from '@/components/ui/Button'
import { Spinner } from '@/components/auth/Fields'
import styles from './vendas.module.css'

/**
 * Emitir a NFC-e de uma venda ja fechada — NR-265.
 *
 * So o PDV emitia, no instante em que a venda fechava. Quem saia dali, por
 * falta de certificado, por uma recusa da SEFAZ ou porque o cliente voltou no
 * dia seguinte, nao tinha mais onde pedir a nota: a tela dizia "confira em
 * Vendas", e em Vendas so havia "Nenhuma NFC-e emitida".
 *
 * Mostra tambem a nota pedida e sem resposta (TRI-024) e a RECUSA, com o motivo e o
 * botao de tentar de novo: e aqui que o lojista volta depois de corrigir o produto
 * ou o CSC. Em venda estornada so mostra: nada mais se emite.
 */
export default function EmitirNfce({
  vendaId,
  isSaleReversed,
  onEmitida,
  onBaixarXml,
}: {
  vendaId: string
  isSaleReversed: boolean
  onEmitida: (nota: NfceEmitida) => void
  /** O XML da nota cancelada, para o contador — TRI-041. */
  onBaixarXml: () => void
}) {
  const [view, setView] = useState<NfceView | null>(null)
  const [podeEmitir, setPodeEmitir] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const [emitindo, setEmitindo] = useState(false)

  useEffect(() => {
    let cancelado = false
    void (async () => {
      const [estado, fiscal] = await Promise.all([estadoDaNota(vendaId), prontidaoFiscal()])
      if (cancelado) return
      if (estado?.status === 'authorized' || estado?.status === 'contingency') {
        /* Saiu entre a pagina carregar e esta consulta. */
        onEmitida(paraNfceEmitida(estado))
        return
      }
      setView(describeNfce(estado, isSaleReversed))
      setPodeEmitir(fiscal.certificado === 'valido')
    })()
    return () => {
      cancelado = true
    }
    /* So a venda decide a consulta: `onEmitida` muda a cada render do pai. */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vendaId, isSaleReversed])

  async function emitir() {
    setEmitindo(true)
    setErro(null)
    const r = await emitirNfce(vendaId)
    setEmitindo(false)
    if (r.ok) {
      onEmitida(r.nota)
      return
    }
    if (r.isPending !== true) {
      setView(describeNfce({ status: 'pending' }, isSaleReversed))
      setErro(r.error)
      return
    }

    const estado = await estadoDaNota(vendaId)
    if (estado?.status === 'authorized' || estado?.status === 'contingency') {
      onEmitida(paraNfceEmitida(estado))
      return
    }
    setView(describeNfce(estado, isSaleReversed))
  }

  if (view === null) {
    return (
      <p className={styles.semNota}>
        <Spinner size={14} /> Consultando a NFC-e...
      </p>
    )
  }

  return (
    <div className={styles.notaDetalhe}>
      {view.badge !== null ? <Badge tone={view.badge.tone}>{view.badge.label}</Badge> : null}
      <span className={styles.semNota}>{view.text}</span>
      {/* Sem certificado, quem explica e o bloco da NFS-e, logo abaixo. */}
      {podeEmitir && view.action !== null ? (
        <Button size="sm" onClick={() => void emitir()} disabled={emitindo}>
          {emitindo ? 'Emitindo...' : erro !== null ? 'Tentar de novo' : view.action}
        </Button>
      ) : null}
      {view.hasXml === true ? (
        <Button variant="ghost" size="sm" onClick={onBaixarXml}>
          Baixar XML
        </Button>
      ) : null}
      {erro !== null ? (
        <p className={styles.erro} role="alert">
          {erro}
        </p>
      ) : null}
    </div>
  )
}
