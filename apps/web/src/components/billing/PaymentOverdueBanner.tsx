'use client'

import Link from 'next/link'
import { useState } from 'react'
import { textoDoAviso } from '@/lib/assinatura-api'
import { IconClose } from '../Icons'
import { useSubscription } from './SubscriptionProvider'
import styles from './billing.module.css'

/**
 * A faixa da mensalidade — NR-216, NR-262.
 *
 * Aparece quando ha o que fazer: o teste acabando, a fatura chegando, atraso,
 * bloqueio proximo, restrita ou encerrada. Antes so aparecia DEPOIS do atraso,
 * e o lojista descobria o fim do teste pela tela bloqueada — o RF-111 pede o
 * contrario.
 *
 * Qual aviso vale hoje, e ate que dia, e o servidor quem diz; o texto e o
 * mesmo do app.
 *
 * Fica no topo do painel em tom de alerta (ambar) — nunca vermelho, que
 * fica reservado para erro critico. Pode ser recolhido, mas volta a cada
 * navegacao: e um aviso persistente, nao uma notificacao descartavel.
 */
export default function PaymentOverdueBanner() {
  const { situacao } = useSubscription()
  const [recolhido, setRecolhido] = useState(false)

  const aviso = textoDoAviso(situacao)
  if (aviso === null) return null

  if (recolhido) {
    return (
      <button type="button" className={styles.bannerCollapsed} onClick={() => setRecolhido(false)}>
        <span className={styles.bannerDot} aria-hidden="true" />
        {aviso.titulo}
      </button>
    )
  }

  return (
    <div className={styles.banner} role="status">
      <span className={styles.bannerIcon} aria-hidden="true">
        !
      </span>

      <p className={styles.bannerText}>
        <strong>{aviso.titulo}.</strong> {aviso.detalhe}
      </p>

      <Link href="/app/assinatura" className={styles.bannerCta}>
        {aviso.acao}
      </Link>

      <button
        type="button"
        className={styles.bannerClose}
        onClick={() => setRecolhido(true)}
        aria-label="Recolher aviso"
      >
        <IconClose size={17} />
      </button>
    </div>
  )
}
