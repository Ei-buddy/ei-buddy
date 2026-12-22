import type {
  MyPartnerCommission,
  PartnerCommission,
  RecordPartnerPayoutInput,
} from '@na-regua/contracts'
import type { ExecutionContext, UserId } from '../context.js'
import type { PartnerApplicationRepository } from '../ports/partner-application-repository.js'
import {
  exigirSuperAdmin,
  type ReviewPartnerApplicationDeps,
} from './review-partner-application.js'

/**
 * A comissao do Parceiro — NR-279, ADR-0013.
 *
 * O percentual vale sobre o que a loja indicada PAGOU, mensalidade a
 * mensalidade, enquanto ela pagar: a primeira, com o desconto do cupom, rende
 * menos que as seguintes. A conta nasce no banco, junto com a mensalidade; aqui
 * fica quem pode ver e quem pode registrar o repasse.
 *
 * O dinheiro sai por fora, num Pix. O sistema guarda a prova e nao deixa pagar
 * mais do que se deve.
 */
export async function listPartnerCommissions(
  deps: Pick<ReviewPartnerApplicationDeps, 'partners' | 'platformAdmin'>,
  requestedBy: UserId,
): Promise<readonly PartnerCommission[]> {
  await exigirSuperAdmin(deps, requestedBy)
  return deps.partners.listCommissions(requestedBy)
}

export async function recordPartnerPayout(
  deps: Pick<ReviewPartnerApplicationDeps, 'partners' | 'platformAdmin'>,
  requestedBy: UserId,
  partnerId: string,
  input: RecordPartnerPayoutInput,
): Promise<void> {
  await exigirSuperAdmin(deps, requestedBy)
  await deps.partners.recordPayout({
    requestedBy,
    partnerId,
    payoutId: input.payoutId,
    amountCents: input.amountCents,
    note: input.note,
  })
}

/** O proprio Parceiro. `undefined` enquanto a candidatura nao foi aprovada. */
export async function getMyPartnerCommission(
  deps: { readonly partners: PartnerApplicationRepository },
  ctx: ExecutionContext,
): Promise<MyPartnerCommission | undefined> {
  return deps.partners.commissionOf(ctx.companyId)
}
