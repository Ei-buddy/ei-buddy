'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { ClosedAccount, ClosedAccountsOutput } from '@na-regua/contracts'
import {
  checkUsageEventDeletion,
  deleteUsageEvents,
  loadClosedAccounts,
} from '@/lib/closed-accounts-api'
import {
  ACTION_LABELS,
  actionFor,
  describeDeletion,
  type AccountAction,
} from '@/lib/closed-accounts-text'
import { formatDateTime } from '@/lib/format'
import type { Resultado } from '@/lib/http'
import ConfirmarDialog from '@/components/app/ConfirmarDialog'
import { Button } from '@/components/ui/Button'
import DataTable, { type Column } from '@/components/ui/DataTable'
import { SkeletonLinhas } from '@/components/ui/Skeleton'
import Toast, { type ToastTone } from '@/components/ui/Toast'
import { Badge, Card, EmptyState, PageHeader } from '@/components/ui/UI'
import styles from './closed-accounts.module.css'

/** A leitura e a hora dela: e contra essa hora que a tela diz o que ja da para fazer. */
type Loaded = { readonly result: Resultado<ClosedAccountsOutput>; readonly at: Date }

/**
 * As lojas que encerraram a conta, e a exclusao dos registros de uso delas no
 * servico de medicao — NR-416, FR-037.
 *
 * O encerramento em si continua chegando por Chamados e sendo feito a mao. Aqui
 * fica o que falta DEPOIS dele, que nenhuma outra tela mostrava.
 */
export default function AdminClosedAccountsView() {
  /* Nulo = carregando. */
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [confirming, setConfirming] = useState<ClosedAccount | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [toast, setToast] = useState<{ message: string; tone: ToastTone } | null>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const load = useCallback(async () => {
    const result = await loadClosedAccounts()
    setLoaded({ result, at: new Date() })
  }, [])

  useEffect(() => {
    void (async () => {
      await load()
    })()
  }, [load])

  async function run(
    { companyId, companyName }: ClosedAccount,
    request: (companyId: string) => Promise<Resultado<ClosedAccount>>,
  ) {
    setBusyId(companyId)
    const answer = await request(companyId)
    /* Mesmo com erro: a api pode ter gravado o pedido antes de a resposta se perder. */
    await load()
    setBusyId(null)
    setConfirming(null)
    setToast(
      answer.ok
        ? {
            message: `${companyName}: ${describeDeletion(answer.dados, new Date()).title.toLowerCase()}.`,
            tone: answer.dados.deletion?.status === 'failed' ? 'error' : 'success',
          }
        : { message: answer.erro, tone: 'error' },
    )
    listRef.current?.focus()
  }

  function act(account: ClosedAccount, action: AccountAction) {
    if (action === 'check') return void run(account, checkUsageEventDeletion)
    setConfirming(account)
  }

  return (
    <>
      <PageHeader
        title="Contas encerradas"
        subtitle="As lojas que saíram do EiBuddy, e os registros de uso que falta apagar"
      />

      {loaded === null ? (
        <Card title="Carregando as contas encerradas">
          <SkeletonLinhas linhas={4} />
        </Card>
      ) : !loaded.result.ok ? (
        <LoadError
          result={loaded.result}
          onRetry={() => {
            setLoaded(null)
            void load()
          }}
        />
      ) : (
        <>
          {loaded.result.dados.isDeletionConfigured ? null : <NotConfigured />}
          <div ref={listRef} tabIndex={-1} role="region" aria-label="Lojas encerradas">
            <AccountList output={loaded.result.dados} now={loaded.at} busyId={busyId} onAct={act} />
          </div>
        </>
      )}

      {confirming === null ? null : (
        <ConfirmarDialog
          titulo="Apagar os registros de uso?"
          descricao="Tudo o que o serviço de medição guarda sobre o uso desta loja será apagado, e não dá para desfazer. As outras lojas não mudam. O pedido fica na auditoria com o seu nome."
          detalhe={confirming.companyName}
          rotuloConfirmar="Apagar registros"
          tom="perigo"
          processando={busyId !== null}
          onConfirmar={() => void run(confirming, deleteUsageEvents)}
          onCancelar={() => setConfirming(null)}
        />
      )}

      {toast === null ? null : (
        <Toast message={toast.message} tone={toast.tone} onClose={() => setToast(null)} />
      )}
    </>
  )
}

function NotConfigured() {
  return (
    <p className={styles.notice} role="note">
      <strong>A exclusão dos registros não está configurada.</strong> A lista continua valendo, mas
      não dá para apagar por aqui. Peça a quem cuida do servidor para configurar a chave de
      exclusão.
    </p>
  )
}

const FORBIDDEN = 403

function LoadError({
  result,
  onRetry,
}: {
  result: Resultado<ClosedAccountsOutput> & { ok: false }
  onRetry: () => void
}) {
  /* Tentar de novo nao da acesso a ninguem. */
  if (result.status === FORBIDDEN) {
    return <EmptyState title="Acesso negado" description={result.erro} />
  }
  return (
    <div role="alert">
      <EmptyState
        title="Não deu para carregar as contas encerradas"
        description={result.erro}
        action={
          <Button variant="secondary" onClick={onRetry}>
            Tentar de novo
          </Button>
        }
      />
    </div>
  )
}

function AccountList({
  output: { accounts, isDeletionConfigured },
  now,
  busyId,
  onAct,
}: {
  output: ClosedAccountsOutput
  now: Date
  busyId: string | null
  onAct: (account: ClosedAccount, action: AccountAction) => void
}) {
  if (accounts.length === 0) {
    return (
      <EmptyState
        title="Nenhuma loja encerrou a conta"
        description="A loja aparece aqui depois que o encerramento é concluído. Loja só desativada não entra, porque pode voltar."
      />
    )
  }

  const columns: Column<ClosedAccount>[] = [
    {
      key: 'store',
      header: 'Loja',
      render: ({ companyName }) => <span className={styles.name}>{companyName}</span>,
    },
    {
      key: 'closedAt',
      header: 'Encerrada em',
      render: ({ closedAt }) => <span className={styles.date}>{formatDateTime(closedAt)}</span>,
    },
    {
      key: 'events',
      header: 'Registros de uso',
      stackOnMobile: true,
      render: (account) => <Situation account={account} now={now} />,
    },
    {
      key: 'action',
      header: 'Ação',
      align: 'right',
      render: (account) => {
        const action = isDeletionConfigured ? actionFor(account, now) : null
        if (action === null) return '—'
        const label =
          busyId === account.companyId && action === 'check'
            ? 'Conferindo...'
            : ACTION_LABELS[action]
        return (
          <Button
            size="sm"
            variant="secondary"
            disabled={busyId !== null}
            /* O nome comeca pelo texto visivel: e o que se dita no comando de voz. */
            aria-label={`${label}: ${account.companyName}`}
            onClick={() => onAct(account, action)}
          >
            {label}
          </Button>
        )
      },
    },
  ]

  return (
    <Card title="Lojas encerradas">
      <p className={styles.intro}>
        Ao encerrar uma conta, apague também o que o serviço de medição guardou sobre o uso da loja.
        Loja só desativada não aparece, porque pode voltar.
      </p>
      <DataTable
        label="Lojas encerradas"
        columns={columns}
        rows={accounts}
        getKey={({ companyId }) => companyId}
      />
    </Card>
  )
}

function Situation({ account, now }: { account: ClosedAccount; now: Date }) {
  const { title, detail, tone } = describeDeletion(account, now)
  return (
    <span className={styles.situation}>
      <Badge tone={tone}>{title}</Badge>
      <span className={styles.detail}>{detail}</span>
      {account.deletion === null ? null : (
        <span className={styles.detail}>
          Pedido por {account.deletion.requestedBy} em{' '}
          {formatDateTime(account.deletion.requestedAt)}.
        </span>
      )}
    </span>
  )
}
