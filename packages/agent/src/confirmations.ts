import { randomUUID } from 'node:crypto'
import type {
  ConfirmationDecision,
  ConfirmationOutcome,
  ConfirmationStore,
  DecidedConfirmation,
  PendingConfirmation,
} from '@na-regua/core'

type Decided = DecidedConfirmation & {
  readonly companyId: string
  readonly conversationKey: string
}

/**
 * Confirmacoes em memoria — fake de teste da NR-061.
 *
 * Persistencia em Postgres e US2 (`createConfirmationStore`). Aqui o laço de
 * `processMessage` e testavel sem banco: mesma porta, mesma assinatura.
 */
export class InMemoryConfirmations implements ConfirmationStore {
  private readonly itens = new Map<string, PendingConfirmation>()
  /** Na ordem em que foram decididas. */
  private readonly decididas = new Map<string, Decided>()

  constructor(private readonly agora: () => Date = () => new Date()) {}

  async put(pending: PendingConfirmation): Promise<void> {
    for (const atual of [...this.itens.values()]) {
      if (
        atual.companyId === pending.companyId &&
        atual.conversationKey === pending.conversationKey
      ) {
        this.decidir(atual, 'rejected')
      }
    }
    this.itens.set(pending.id, pending)
  }

  async getOpen(
    companyId: PendingConfirmation['companyId'],
    conversationKey: string,
    _now: Date,
  ): Promise<PendingConfirmation | undefined> {
    for (const pending of this.itens.values()) {
      if (pending.companyId === companyId && pending.conversationKey === conversationKey) {
        return pending
      }
    }
    return undefined
  }

  async resolve(
    companyId: PendingConfirmation['companyId'],
    id: string,
    decision: ConfirmationDecision,
  ): Promise<boolean> {
    const atual = this.itens.get(id)
    if (atual === undefined || atual.companyId !== companyId) return false
    this.decidir(atual, decision)
    return true
  }

  async markDelivered(companyId: string, id: string, deliveredAt: Date): Promise<void> {
    const atual = this.itens.get(id)
    if (atual === undefined || atual.companyId !== companyId) return
    if (atual.deliveredAt !== undefined) return
    this.itens.set(id, { ...atual, deliveredAt })
  }

  async recordOutcome(companyId: string, id: string, outcome: ConfirmationOutcome): Promise<void> {
    const atual = this.decididas.get(id)
    if (atual === undefined || atual.companyId !== companyId) return
    this.decididas.set(id, { ...atual, outcome })
  }

  async listDecided(
    companyId: string,
    conversationKey: string,
    since: Date,
  ): Promise<readonly DecidedConfirmation[]> {
    return [...this.decididas.values()]
      .filter(
        (d) =>
          d.companyId === companyId &&
          d.conversationKey === conversationKey &&
          d.decidedAt.getTime() >= since.getTime(),
      )
      .map(({ companyId: _empresa, conversationKey: _chave, ...decidida }) => decidida)
      .reverse()
  }

  private decidir(pending: PendingConfirmation, decision: ConfirmationDecision): void {
    const { id, companyId, conversationKey, summary } = pending
    this.itens.delete(id)
    this.decididas.set(id, {
      id,
      companyId,
      conversationKey,
      summary,
      decision,
      decidedAt: this.agora(),
    })
  }
}

export function novaConfirmacao(dados: Omit<PendingConfirmation, 'id'>): PendingConfirmation {
  return { id: randomUUID(), ...dados }
}
