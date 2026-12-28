import { createHash } from 'node:crypto'
import type { SettlementOutput } from '@na-regua/contracts'
import { Money } from '@na-regua/money'
import { AppError } from '../app-error.js'
import type { ExecutionContext } from '../context.js'
import type { SettlementTransaction, SettlementUnitOfWork } from '../ports/settlement-writers.js'

/** `replayed`: a baixa ja existia, e nada foi gravado agora. */
export type SettleResult = SettlementOutput & { readonly replayed: boolean }

/**
 * Uma baixa por tentativa — TRI-035, RNF-043.
 *
 * Repetir a chave com o mesmo conteudo devolve a baixa que ja entrou; com outro
 * conteudo, recusa e diz o que entrou. A chave e conferida ANTES do titulo: a
 * repeticao da baixa que quitou nao pode ouvir "este titulo ja esta quitado".
 */
export function settleOnce(
  uow: SettlementUnitOfWork,
  ctx: ExecutionContext,
  attempt:
    { readonly key: string; readonly content: Readonly<Record<string, unknown>> } | undefined,
  settle: (tx: SettlementTransaction) => Promise<SettlementOutput>,
): Promise<SettleResult> {
  return uow.transaction(ctx.companyId, async (tx) => {
    if (attempt === undefined) return { ...(await settle(tx)), replayed: false }

    const contentHash = hashOf(attempt.content)
    const previous = await tx.findAttempt(ctx.companyId, attempt.key)
    if (previous === undefined) {
      const settlement = await settle(tx)
      await tx.saveAttempt(ctx.companyId, {
        key: attempt.key,
        contentHash,
        settlementId: settlement.id,
      })
      return { ...settlement, replayed: false }
    }

    const registered = await tx.findSettlement(ctx.companyId, previous.settlementId)
    if (registered === undefined) {
      throw new Error(`A baixa ${previous.settlementId} da tentativa nao existe.`)
    }
    if (previous.contentHash !== contentHash) throw alreadyRegistered(registered)
    return { ...registered, replayed: true }
  })
}

/* So o resumo e guardado: a observacao da baixa pode ter dado pessoal. */
const hashOf = (content: Readonly<Record<string, unknown>>): string =>
  createHash('sha256')
    .update(JSON.stringify(Object.entries(content).sort(([a], [b]) => (a < b ? -1 : 1))))
    .digest('hex')

function alreadyRegistered(registered: SettlementOutput): AppError {
  const amount = Money.fromCents(registered.amountCents).format()
  const day = registered.settledOn.split('-').reverse().join('/')
  return AppError.conflict(
    `Uma baixa de ${amount}, com data de ${day}, já tinha sido registrada. O que mudou depois ` +
      'não foi gravado. Confira o saldo em aberto antes de lançar outra baixa.',
  )
}
