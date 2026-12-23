import type { AgentReply } from '@na-regua/contracts'
import type {
  ConfirmationStore,
  DecidedConfirmation,
  ExecutionContext,
  PendingConfirmation,
} from '@na-regua/core'
import { errorCode } from './error-code.js'

/** A mesma pausa que encerra o assunto da conversa (ADR-0016). */
const RECENT_DECISION_MS = 2 * 60 * 60_000

/**
 * O canal avisa que a resposta chegou à pessoa — NR-427.
 *
 * Sem este aviso, nenhum "pode" vale para a proposta: gravar o que ela não leu é
 * pior do que perguntar de novo. Por isso uma falha aqui só vai para o log.
 */
export async function confirmDelivery(
  { confirmations }: { readonly confirmations: ConfirmationStore },
  companyId: string,
  { confirmationId }: Pick<AgentReply, 'confirmationId'>,
  deliveredAt: Date,
): Promise<void> {
  if (confirmationId === undefined) return
  try {
    await confirmations.markDelivered(companyId, confirmationId, deliveredAt)
  } catch (error) {
    console.error(
      `Falha ao marcar a entrega da proposta companyId=${companyId} codigo=${errorCode(error)}`,
    )
  }
}

/** A mensagem responde à proposta, ou foi escrita sem que ela tivesse chegado? */
export function wasSeenBefore(
  { deliveredAt }: Pick<PendingConfirmation, 'deliveredAt'>,
  sentAt: Date | undefined,
): boolean {
  if (deliveredAt === undefined || sentAt === undefined) return false
  return deliveredAt.getTime() <= sentAt.getTime()
}

/**
 * As propostas já decididas da conversa, da mais nova para a mais antiga.
 *
 * Servem para explicar, e não para gravar: sem elas a conversa segue.
 */
export async function recentDecisions(
  confirmations: ConfirmationStore,
  ctx: ExecutionContext,
  conversationKey: string,
): Promise<readonly DecidedConfirmation[]> {
  const since = new Date(ctx.now.getTime() - RECENT_DECISION_MS)
  try {
    return await confirmations.listDecided(ctx.companyId, conversationKey, since)
  } catch (error) {
    console.error(
      `Falha ao ler as propostas decididas companyId=${ctx.companyId} requestId=${ctx.requestId} codigo=${errorCode(error)}`,
    )
    return []
  }
}
