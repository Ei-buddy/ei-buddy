import type { ClosedAccount, UsageEventDeletionFailure } from '@na-regua/contracts'
import { formatDateTime } from './format'

/** As palavras da tela "Contas encerradas", e o que se pode fazer em cada estado — NR-416. */

/** O que houve, e o que fazer. */
export const FAILURE_GUIDANCE: Record<UsageEventDeletionFailure, string> = {
  events_in_transit:
    'Ainda há registros desta loja a caminho do serviço de medição. Nada foi apagado. Espere uma hora e tente de novo.',
  unauthorized:
    'O serviço de medição recusou a chave de exclusão: ela venceu, foi apagada ou é de outro projeto. Chame quem cuida do servidor e, com a chave trocada, tente de novo.',
  project_not_found:
    'O serviço de medição não encontrou o projeto. Chame quem cuida do servidor para conferir o número do projeto e tente de novo.',
  unavailable: 'O serviço de medição não respondeu. Espere alguns minutos e tente de novo.',
  unexpected_answer:
    'O serviço de medição respondeu algo que o EiBuddy não reconhece, e não dá para afirmar que apagou. Tente de novo; se repetir, chame o time de desenvolvimento.',
  shared_profile:
    'No serviço de medição, esta loja está no mesmo perfil de outro identificador, e apagar levaria os dois. Nada foi apagado. Chame o time de desenvolvimento.',
}

export type DeletionText = {
  readonly title: string
  readonly detail: string
  readonly tone: 'neutral' | 'info' | 'success' | 'danger'
}

const isTooEarly = ({ deletableFrom }: ClosedAccount, now: Date) => now < new Date(deletableFrom)

export function describeDeletion(account: ClosedAccount, now: Date): DeletionText {
  const { deletion } = account
  if (deletion === null) {
    return {
      title: 'Ainda não apagados',
      detail: isTooEarly(account, now)
        ? `Ainda pode haver registro a caminho. Dá para apagar a partir de ${formatDateTime(account.deletableFrom)}.`
        : 'Os registros de uso desta loja continuam no serviço de medição.',
      tone: 'neutral',
    }
  }
  switch (deletion.status) {
    case 'requested':
      return {
        title: 'Pedido em andamento',
        detail: 'Se continuar assim em alguns minutos, tente de novo. Repetir é seguro.',
        tone: 'info',
      }
    case 'failed':
      return {
        title: 'Não deu para apagar',
        detail: FAILURE_GUIDANCE[deletion.failure ?? 'unexpected_answer'],
        tone: 'danger',
      }
    case 'queued':
      return {
        title: 'Na fila para apagar',
        detail:
          'O serviço de medição aceitou o pedido e apaga nos fins de semana. Pode levar até duas semanas. Confira depois.',
        tone: 'info',
      }
    case 'completed':
      return {
        title: 'Apagados',
        detail: `O serviço de medição confirmou em ${formatDateTime(deletion.completedAt ?? deletion.requestedAt)}.`,
        tone: 'success',
      }
    case 'nothing_found':
      return {
        title: 'Nada para apagar',
        detail: 'O serviço de medição não tem nenhum registro desta loja.',
        tone: 'success',
      }
  }
}

export type AccountAction = 'delete' | 'retry' | 'check'

export const ACTION_LABELS: Record<AccountAction, string> = {
  delete: 'Apagar registros',
  retry: 'Tentar de novo',
  check: 'Conferir',
}

export function actionFor(account: ClosedAccount, now: Date): AccountAction | null {
  if (isTooEarly(account, now)) return null
  switch (account.deletion?.status) {
    case undefined:
      return 'delete'
    case 'requested':
    case 'failed':
      return 'retry'
    case 'queued':
      return 'check'
    case 'completed':
    case 'nothing_found':
      return null
  }
}
