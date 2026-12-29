import type { AnnouncedPolicyChange, PolicyChangeNotice } from '@na-regua/contracts'
import type { CompanyId, UserId } from '../context.js'
import { hojeDaLoja } from '../dia-no-fuso.js'
import type { UserDirectory } from '../ports/identity.js'
import type { PolicyNoticeViews } from '../ports/policy-notice-views.js'

/**
 * Aviso de que a Politica VAI mudar — NR-415, spec 014 FR-034.
 *
 * Nao substitui o reaceite (`legal-consent.ts`): este aviso vem antes de a versao valer
 * e nao pede aceite; aquele vem depois, e pede. No dia em que ela passa a valer, o
 * aviso some e o reaceite assume.
 */

export type PolicyChangeNoticeDeps = {
  readonly announcedPolicyChange: AnnouncedPolicyChange | null
  readonly policyNoticeViews: PolicyNoticeViews
  readonly users: Pick<UserDirectory, 'findMembership'>
}

/** `companyId` nulo: a pessoa entrou e ainda nao escolheu loja. */
export type PolicyChangeViewer = {
  readonly userId: UserId
  readonly companyId: CompanyId | null
}

const NOTHING_TO_SHOW: PolicyChangeNotice = { change: null }

/**
 * Loja ativa sem vinculo so existe para o Super Admin que entrou na loja de outra
 * pessoa, como em `loadProfile`. O que ele ve ali nao conta para ninguem.
 */
async function isInsideSomeoneElsesCompany(
  deps: PolicyChangeNoticeDeps,
  { companyId, userId }: PolicyChangeViewer,
): Promise<boolean> {
  if (companyId === null) return false
  return (await deps.users.findMembership(companyId, userId)) === undefined
}

/** O aviso que esta pessoa ainda precisa ver. */
export async function pendingPolicyChange(
  deps: PolicyChangeNoticeDeps,
  viewer: PolicyChangeViewer,
  now: Date,
): Promise<PolicyChangeNotice> {
  const change = deps.announcedPolicyChange
  if (change === null || hojeDaLoja(now) >= change.version) return NOTHING_TO_SHOW
  if (await isInsideSomeoneElsesCompany(deps, viewer)) return NOTHING_TO_SHOW
  if (await deps.policyNoticeViews.hasSeen(viewer.userId, change.version)) return NOTHING_TO_SHOW

  return { change: { version: change.version, summary: change.summary } }
}

/**
 * Registra que a pessoa viu o aviso da `version` que estava na tela dela.
 *
 * Versao que nao e a pendente nao grava: ou ja foi vista, ou o anuncio mudou com a tela
 * aberta. Devolve o que falta ver, que neste segundo caso e o anuncio novo.
 */
export async function recordPolicyChangeSeen(
  deps: PolicyChangeNoticeDeps,
  viewer: PolicyChangeViewer,
  version: string,
  now: Date,
): Promise<PolicyChangeNotice> {
  const pending = await pendingPolicyChange(deps, viewer, now)
  if (pending.change?.version !== version) return pending

  await deps.policyNoticeViews.record(viewer.userId, version)
  return NOTHING_TO_SHOW
}
