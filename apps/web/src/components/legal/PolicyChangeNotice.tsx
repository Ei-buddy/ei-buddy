'use client'

import type { PolicyChangeNotice as Notice } from '@na-regua/contracts'
import Link from 'next/link'
import { type FocusEvent, useEffect, useRef, useState } from 'react'
import { ANNOUNCED_CHANGE_ANCHOR, CAMINHO_DO_DOCUMENTO, effectiveDateOf } from '@/lib/legal'
import { fetchPolicyChangeNotice, markPolicyChangeSeen } from '@/lib/legal-api'
import styles from './aviso-de-reaceite.module.css'

/**
 * Aviso de que a Politica VAI mudar — NR-415, FR-034.
 *
 * Vem antes de a versao valer e nao pede aceite: quem pede, depois, e o
 * `AvisoDeReaceite`. Fica no fluxo da pagina, sem cobrir nada e sem tomar o foco, porque
 * pode aparecer no meio de uma venda.
 *
 * So conta como visto quem toca em "Entendi". Aparecer nao basta: no caixa, a faixa
 * passaria sem ninguem ler, e o registro diria que a pessoa foi avisada.
 */
export default function PolicyChangeNotice() {
  const [change, setChange] = useState<Notice['change']>(null)
  const area = useRef<HTMLDivElement>(null)
  const focusedBefore = useRef<HTMLElement | null>(null)

  useEffect(() => {
    void (async () => {
      const r = await fetchPolicyChangeNotice()
      /* Sem resposta, a pessoa trabalha: o aviso aparece no proximo acesso. */
      if (r.ok) setChange(r.dados.change)
    })()
  }, [])

  function rememberFocus(event: FocusEvent<HTMLDivElement>) {
    const from = event.relatedTarget
    if (event.currentTarget.contains(from)) return
    focusedBefore.current = from instanceof HTMLElement ? from : null
  }

  async function acknowledge(version: string) {
    /* Fecha antes da resposta: uma falha nossa nao prende o aviso na tela. Sem o
       registro, ele volta no proximo acesso. */
    setChange(null)
    /* O foco volta para onde estava: na venda, e a busca de produto. */
    const back = focusedBefore.current?.isConnected ? focusedBefore.current : area.current
    back?.focus()

    const r = await markPolicyChangeSeen(version)
    if (r.ok) setChange(r.dados.change)
  }

  return (
    /* A area existe antes do aviso: e o que faz o leitor de tela anuncia-lo quando chega. */
    <div ref={area} tabIndex={-1} className={styles.area} aria-live="polite">
      {change === null ? null : (
        <div
          className={styles.aviso}
          role="region"
          aria-label="Mudança na Política de Privacidade"
          onFocus={rememberFocus}
        >
          <div className={styles.texto}>
            <strong className={styles.titulo}>
              A Política de Privacidade muda em {effectiveDateOf(change.version)}.
            </strong>{' '}
            <span>{change.summary}</span>{' '}
            <Link
              href={`${CAMINHO_DO_DOCUMENTO.privacy}#${ANNOUNCED_CHANGE_ANCHOR}`}
              target="_blank"
              rel="noreferrer noopener"
              className={styles.link}
            >
              Ver o que muda
            </Link>
          </div>

          <button
            type="button"
            className={styles.botao}
            onClick={() => void acknowledge(change.version)}
          >
            Entendi
          </button>
        </div>
      )}
    </div>
  )
}
