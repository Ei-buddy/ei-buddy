import { pedir, type Resultado } from './http'
import type { PixKeyType } from './auth-api'

/**
 * Conta de Parceiro — NR-115, ADR-0013.
 *
 * Fila de aprovacao (painel do Super Admin) e self-service (a propria
 * empresa le/reenvia a candidatura dela) — mesma separacao de
 * `apps/api/src/routes/partners.ts`.
 */

export type CandidaturaDeParceiro = {
  partnerId: string
  companyId: string
  companyName: string
  companyPhone: string
  companyEmail: string
  pixKey: string
  pixKeyType: PixKeyType
  message: string
  couponCode: string | null
  createdAt: string
}

export const listarParceirosPendentes = (): Promise<
  Resultado<{ applications: CandidaturaDeParceiro[] }>
> => pedir('/api/admin/parceiros')

export const aprovarParceiro = (
  partnerId: string,
  note?: string,
): Promise<Resultado<{ ok: true }>> =>
  pedir(`/api/admin/parceiros/${partnerId}/aprovar`, {
    method: 'POST',
    body: JSON.stringify(note === undefined ? {} : { note }),
  })

/** Recusa exige motivo: o parceiro le o motivo antes de reenviar. */
export const recusarParceiro = (
  partnerId: string,
  note: string,
): Promise<Resultado<{ ok: true }>> =>
  pedir(`/api/admin/parceiros/${partnerId}/recusar`, {
    method: 'POST',
    body: JSON.stringify({ note }),
  })

export type MinhaCandidatura = {
  partnerId: string
  status: 'pending' | 'active' | 'rejected'
  pixKey: string
  pixKeyType: PixKeyType
  message: string
  reviewNote: string | null
  couponCode: string | null
  createdAt: string
  reviewedAt: string | null
}

/** O que o Parceiro ganhou e ja recebeu — NR-279. O saldo vem calculado do servidor. */
export type TotaisDoParceiro = {
  commissionPercent: number
  /** Lojas que entraram com o cupom. Quais, o Parceiro nao ve. */
  referredCount: number
  earnedCents: number
  paidCents: number
  /** Negativo quando uma mensalidade foi estornada depois do repasse. */
  balanceCents: number
  lastPayoutAt: string | null
}

export const buscarMinhaCandidatura = (): Promise<
  Resultado<{ application: MinhaCandidatura | null; commission: TotaisDoParceiro | null }>
> => pedir('/api/parceiros/mim')

export const reenviarCandidatura = (input: {
  pixKey: string
  pixKeyType: PixKeyType
  message: string
}): Promise<Resultado<{ ok: true }>> =>
  pedir('/api/parceiros/reenviar', { method: 'POST', body: JSON.stringify(input) })

/* --- Comissao dos Parceiros, para o Super Admin — NR-279 --------------- */

export type ComissaoDoParceiro = TotaisDoParceiro & {
  partnerId: string
  companyName: string
  companyPhone: string
  companyEmail: string
  pixKey: string
  pixKeyType: PixKeyType
  couponCode: string | null
}

export const listarComissoes = (): Promise<Resultado<{ partners: ComissaoDoParceiro[] }>> =>
  pedir('/api/admin/parceiros/comissoes')

/**
 * Registra um Pix JA feito. O `payoutId` nasce uma vez por formulario aberto: se
 * a resposta se perder e a pessoa clicar de novo, o servidor reconhece o mesmo
 * repasse.
 */
export const registrarRepasse = (
  partnerId: string,
  repasse: { payoutId: string; amountCents: number; note?: string },
): Promise<Resultado<{ ok: true }>> =>
  pedir(`/api/admin/parceiros/${encodeURIComponent(partnerId)}/repasses`, {
    method: 'POST',
    body: JSON.stringify(repasse),
  })

export const ROTULO_TIPO_DE_CHAVE: Record<PixKeyType, string> = {
  CPF: 'CPF',
  CNPJ: 'CNPJ',
  EMAIL: 'E-mail',
  PHONE: 'Telefone',
  EVP: 'Chave aleatória',
}
