import type { UserId } from '../context.js'

/**
 * Quem viu o aviso de mudanca da politica, e quando — NR-415, migration 0069.
 *
 * Da PESSOA, como o aceite (`LegalConsentRepository`): quem tem duas lojas ve uma vez.
 */
export type PolicyNoticeViews = {
  hasSeen(userId: UserId, version: string): Promise<boolean>
  /** Repetir nao muda nada: vale a primeira vez. */
  record(userId: UserId, version: string): Promise<void>
}
