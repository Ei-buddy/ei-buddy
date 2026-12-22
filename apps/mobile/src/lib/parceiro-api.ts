import { chamarApi } from './api'

/**
 * Conta de Parceiro — NR-115, NR-279, ADR-0013. As mesmas rotas do web: a
 * propria candidatura, o reenvio e o que as indicacoes renderam.
 */

export type TipoDeChave = 'CPF' | 'CNPJ' | 'EMAIL' | 'PHONE' | 'EVP'

export const TIPOS_DE_CHAVE: [TipoDeChave, string][] = [
  ['CPF', 'CPF'],
  ['CNPJ', 'CNPJ'],
  ['EMAIL', 'E-mail'],
  ['PHONE', 'Telefone'],
  ['EVP', 'Aleatória'],
]

export type MinhaCandidatura = {
  partnerId: string
  status: 'pending' | 'active' | 'rejected'
  pixKey: string
  pixKeyType: TipoDeChave
  message: string
  reviewNote: string | null
  couponCode: string | null
}

/** O saldo vem calculado do servidor, e pode ser negativo depois de um estorno. */
export type TotaisDoParceiro = {
  commissionPercent: number
  referredCount: number
  earnedCents: number
  paidCents: number
  balanceCents: number
  lastPayoutAt: string | null
}

type Resultado<T> = { ok: true; dados: T } | { ok: false; erro: string }

export async function buscarMinhaCandidatura(): Promise<
  Resultado<{ application: MinhaCandidatura | null; commission: TotaisDoParceiro | null }>
> {
  const r = await chamarApi<{
    application: MinhaCandidatura | null
    commission: TotaisDoParceiro | null
  }>('/parceiros/mim')
  return r.ok ? { ok: true, dados: r.dados } : { ok: false, erro: r.message }
}

export async function reenviarCandidatura(entrada: {
  pixKey: string
  pixKeyType: TipoDeChave
  message: string
}): Promise<Resultado<null>> {
  const r = await chamarApi<unknown>('/parceiros/reenviar', {
    method: 'POST',
    body: {
      pixKey: entrada.pixKey.trim(),
      pixKeyType: entrada.pixKeyType,
      message: entrada.message.trim(),
    },
  })
  return r.ok ? { ok: true, dados: null } : { ok: false, erro: r.message }
}
