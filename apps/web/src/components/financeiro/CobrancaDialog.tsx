'use client'

import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import {
  cobradoHoje,
  descreverUltimaCobranca,
  prepararCobranca,
  type RascunhoDaCobranca,
  registrarCobranca,
} from '@/lib/cobranca-api'
import { formatCentavos } from '@/lib/format'
import { abrirWhatsApp, enderecoDoWeb } from '@/lib/whatsapp'
import { useDialogo } from '@/components/app/useDialogo'
import { useTrackOnOpen } from '@/components/uso/use-track-on-open'
import { Button } from '@/components/ui/Button'
import { SkeletonLinhas } from '@/components/ui/Skeleton'
import { IconClose } from '@/components/Icons'
import styles from './financeiro.module.css'

/**
 * Cobrar pelo WhatsApp da loja — US-033, RF-069.
 *
 * A mensagem aparece ANTES de abrir a conversa: e o nome da loja que vai nela.
 * O registro sai no mesmo clique que abre o WhatsApp, porque o sistema nao ve o
 * "enviar" do aplicativo — e quem abriu a conversa com a cobranca pronta cobrou.
 */
export default function CobrancaDialog({
  clienteId,
  clienteNome,
  tituloId,
  naFicha = false,
  onCobrado,
  onFechar,
}: {
  clienteId: string
  clienteNome: string
  /** Sem ele, cobra tudo o que o cliente tem em aberto. */
  tituloId?: string
  /** Aberto de dentro da ficha: nao oferece ir para onde ja se esta. */
  naFicha?: boolean
  /** A tela recarrega: a data da ultima cobranca mora no titulo. */
  onCobrado: (mensagem: string) => void
  onFechar: () => void
}) {
  const [rascunho, setRascunho] = useState<RascunhoDaCobranca | null>(null)
  const [erro, setErro] = useState<string | null>(null)
  const [abrindo, setAbrindo] = useState(false)
  const [bloqueado, setBloqueado] = useState<string | null>(null)
  const ref = useRef<HTMLDivElement>(null)

  useDialogo(ref, onFechar, abrindo)
  useTrackOnOpen('charge_started')

  useEffect(() => {
    let cancelado = false
    void (async () => {
      const r = await prepararCobranca(clienteId, tituloId)
      if (cancelado) return
      if (r.ok) setRascunho(r.dados)
      else setErro(r.erro)
    })()
    return () => {
      cancelado = true
    }
  }, [clienteId, tituloId])

  async function cobrar() {
    if (rascunho === null) return
    setAbrindo(true)
    setErro(null)

    /* A janela pode estar aberta ha tempo: outra aba registrou que o cliente nao
       quer mensagem, ou recebeu parte da divida — TRI-037. */
    const atual = await prepararCobranca(clienteId, tituloId)
    if (!atual.ok) {
      setAbrindo(false)
      /* A sessao vencida nao recusa a cobranca: ela entra e toca de novo. */
      const recusada = atual.status !== undefined && atual.status < 500 && atual.status !== 401
      if (recusada) setRascunho(null)
      setErro(atual.erro)
      return
    }
    if (atual.dados.text !== rascunho.text || atual.dados.phone !== rascunho.phone) {
      setAbrindo(false)
      setRascunho(atual.dados)
      setErro('A cobrança mudou desde que você abriu esta janela. Confira e abra o WhatsApp.')
      return
    }

    /* Os dois no mesmo clique: abrir aba fora do gesto e barrado como pop-up,
       e no celular a pagina some assim que o WhatsApp abre. */
    const registro = registrarCobranca(clienteId, rascunho.receivableIds)
    const destino = { texto: rascunho.text, telefone: rascunho.phone }
    const caminho = await abrirWhatsApp(destino)
    const r = await registro
    setAbrindo(false)

    if (!r.ok) {
      setErro(`A conversa abriu, mas a cobrança não ficou registrada: ${r.erro}`)
      return
    }
    if (caminho === 'bloqueado') {
      setBloqueado(enderecoDoWeb(destino))
      return
    }
    onCobrado(`Cobrança de ${clienteNome} registrada.`)
  }

  const ultima = rascunho === null ? null : descreverUltimaCobranca(rascunho)

  return (
    <div className={styles.dialogRoot}>
      <button
        type="button"
        className={styles.dialogBackdrop}
        onClick={() => !abrindo && onFechar()}
        aria-label="Fechar"
      />

      <div
        ref={ref}
        className={`${styles.dialogPainel} ${styles.dialogLargo}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="cobranca-titulo"
        tabIndex={-1}
      >
        <header className={styles.dialogCabecalho}>
          <h2 id="cobranca-titulo" className={styles.dialogTitulo}>
            Cobrar {clienteNome}
          </h2>
          <button
            type="button"
            className={styles.dialogFechar}
            onClick={onFechar}
            disabled={abrindo}
            aria-label="Fechar"
          >
            <IconClose size={18} />
          </button>
        </header>

        {rascunho !== null ? (
          <>
            <div className={styles.baixaSaldo}>
              <span>Em aberto</span>
              <strong>{formatCentavos(rascunho.totalCents)}</strong>
            </div>

            {ultima !== null ? (
              <p
                className={
                  cobradoHoje(rascunho.lastChargedAt)
                    ? styles.cobrancaRepetida
                    : styles.baixaRestante
                }
              >
                {ultima}.
              </p>
            ) : null}

            <div className={styles.estornoMotivo}>
              <span>Mensagem</span>
              <p className={styles.cobrancaTexto}>{rascunho.text}</p>
            </div>
          </>
        ) : erro === null ? (
          <SkeletonLinhas />
        ) : null}

        {bloqueado !== null ? (
          <p className={styles.baixaRestante} role="status">
            O aplicativo do WhatsApp não abriu e o navegador bloqueou a aba nova.{' '}
            <a
              href={bloqueado}
              target="_blank"
              rel="noopener noreferrer"
              className={styles.cobrancaLink}
              onClick={() => onCobrado(`Cobrança de ${clienteNome} registrada.`)}
            >
              Abrir no WhatsApp Web
            </a>
          </p>
        ) : null}

        {erro !== null ? (
          <p className={styles.baixaErro} role="alert">
            {erro} {/* Telefone e aceite se resolvem na ficha: o erro leva ate la. */}
            {rascunho === null && !naFicha ? (
              <Link href={`/app/clientes/${clienteId}`} className={styles.cobrancaLink}>
                Abrir a ficha do cliente
              </Link>
            ) : null}
          </p>
        ) : null}

        <div className={styles.dialogAcoes}>
          <Button variant="secondary" onClick={onFechar} disabled={abrindo}>
            Fechar
          </Button>
          {rascunho !== null && bloqueado === null ? (
            <Button onClick={() => void cobrar()} disabled={abrindo}>
              {abrindo ? 'Abrindo...' : 'Abrir WhatsApp'}
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  )
}
