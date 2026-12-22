'use client'

import { useEffect, useState } from 'react'
import {
  emitirNfce,
  estadoDaNota,
  paraNfceEmitida,
  prontidaoFiscal,
  type NfceEmitida,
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
 * Mostra tambem a RECUSA, com o motivo e o botao de tentar de novo: e aqui que
 * o lojista volta depois de corrigir o produto ou o CSC.
 */
export default function EmitirNfce({
  vendaId,
  onEmitida,
}: {
  vendaId: string
  onEmitida: (nota: NfceEmitida) => void
}) {
  const [carregou, setCarregou] = useState(false)
  const [podeEmitir, setPodeEmitir] = useState(false)
  const [cancelada, setCancelada] = useState(false)
  const [recusa, setRecusa] = useState<string | null>(null)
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
      setRecusa(estado?.status === 'rejected' ? estado.rejection.message : null)
      setCancelada(estado?.status === 'cancelled')
      setPodeEmitir(fiscal.certificado === 'valido')
      setCarregou(true)
    })()
    return () => {
      cancelado = true
    }
    /* So a venda decide a consulta: `onEmitida` muda a cada render do pai. */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vendaId])

  async function emitir() {
    setEmitindo(true)
    setErro(null)
    const r = await emitirNfce(vendaId)
    setEmitindo(false)
    if (!r.ok) {
      setRecusa(null)
      setErro(r.error)
      return
    }
    onEmitida(r.nota)
  }

  if (!carregou) {
    return (
      <p className={styles.semNota}>
        <Spinner size={14} /> Consultando a NFC-e...
      </p>
    )
  }

  if (cancelada) return <p className={styles.semNota}>NFC-e cancelada.</p>

  return (
    <div className={styles.notaDetalhe}>
      {recusa !== null ? (
        <>
          <Badge tone="danger">NFC-e recusada</Badge>
          <span className={styles.semNota}>{recusa}</span>
        </>
      ) : (
        <span className={styles.semNota}>Nenhuma NFC-e emitida para esta venda.</span>
      )}
      {/* Sem certificado, quem explica e o bloco da NFS-e, logo abaixo. */}
      {podeEmitir ? (
        <Button size="sm" onClick={() => void emitir()} disabled={emitindo}>
          {emitindo
            ? 'Emitindo...'
            : recusa !== null || erro !== null
              ? 'Tentar de novo'
              : 'Emitir NFC-e'}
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
