'use client'

import {
  useId,
  useState,
  type ButtonHTMLAttributes,
  type ComponentType,
  type ReactNode,
} from 'react'
import { reportScreen, type ReportOutcome } from '@/lib/screen-report'
import styles from './screen-error-actions.module.css'

export type ActionButton = ComponentType<
  {
    variant: 'primary' | 'secondary'
    children: ReactNode
  } & ButtonHTMLAttributes<HTMLButtonElement>
>

type ReportState = ReportOutcome | { readonly status: 'idle' | 'sending' }

const REPORT_LABEL: Partial<Record<ReportState['status'], string>> = {
  sending: 'Avisando o suporte...',
  sent: 'Suporte avisado',
}

/**
 * "Tentar de novo", "Avisar o suporte" e o codigo do erro — NR-404.
 *
 * Serve as tres telas de erro do site. Nao usa cor do tema: herda a do texto em
 * volta, porque uma delas aparece sem a folha de estilos do layout.
 */
export default function ScreenErrorActions({
  code,
  onRetry,
  ActionButton,
  isSignedOutLikely = false,
}: {
  code: string
  onRetry: () => void
  ActionButton: ActionButton
  /** Fora do painel, quem ve a tela pode nem ter entrado na conta. */
  isSignedOutLikely?: boolean
}) {
  const [report, setReport] = useState<ReportState>({ status: 'idle' })
  const [copyMessage, setCopyMessage] = useState('')
  const contentsId = useId()
  const isReportClosed = report.status === 'sending' || report.status === 'sent'

  async function sendReport() {
    if (isReportClosed) return
    setReport({ status: 'sending' })
    setReport(await reportScreen(code))
  }

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(code)
      setCopyMessage('Código copiado.')
    } catch {
      setCopyMessage('Não deu para copiar. Selecione o código e copie.')
    }
  }

  return (
    <div className={styles.bloco}>
      <div className={styles.botoes}>
        <ActionButton variant="primary" onClick={onRetry}>
          Tentar de novo
        </ActionButton>
        {/* `aria-disabled`, e nao `disabled`: desligado, o botao perderia o foco
            no meio do envio. */}
        <ActionButton
          variant="secondary"
          aria-disabled={isReportClosed}
          aria-describedby={contentsId}
          onClick={() => void sendReport()}
        >
          {REPORT_LABEL[report.status] ?? 'Avisar o suporte'}
        </ActionButton>
      </div>

      <p role="status" className={styles.resultado}>
        <ReportMessage report={report} />
      </p>

      <div className={styles.codigo}>
        <span>Código do erro:</span>
        <code className={styles.valor}>{code}</code>
        <button type="button" className={styles.copiar} onClick={() => void copyCode()}>
          Copiar código
        </button>
      </div>
      <p role="status" className={styles.apoio}>
        {copyMessage}
      </p>

      <p id={contentsId} className={styles.apoio}>
        O aviso leva só o código, o nome da tela e a versão do sistema. Nada do que você digitou.
      </p>
      {isSignedOutLikely && report.status !== 'signed-out' ? (
        <p className={styles.apoio}>
          Para avisar o suporte é preciso estar na sua conta. Se ainda não entrou, guarde o código e{' '}
          <SupportLink />.
        </p>
      ) : null}
    </div>
  )
}

/** O mesmo caminho do rodape do site: a conversa com o suporte fica depois do login. */
function SupportLink() {
  return (
    /* `a`, e nao `Link`: a navegacao por dentro pode ser justamente o que quebrou. */
    <a href="/login" className={styles.link}>
      entre para falar com o suporte
    </a>
  )
}

function ReportMessage({ report }: { report: ReportState }) {
  switch (report.status) {
    case 'idle':
      return null
    case 'sending':
      return 'Enviando o aviso...'
    case 'sent':
      return `Aviso enviado. O chamado é o ${report.protocol}, e a resposta chega em Suporte.`
    case 'not-sent':
      return 'O aviso não saiu. Toque em "Avisar o suporte" outra vez ou copie o código e mande depois, em Suporte.'
    case 'signed-out':
      return (
        <>
          O aviso não saiu, porque você não está na sua conta. Copie o código e <SupportLink />.
        </>
      )
    case 'refused':
      return `O aviso não saiu. ${report.reason} Copie o código e passe para quem cuida da loja.`
  }
}
