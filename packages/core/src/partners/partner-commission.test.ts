import { describe, expect, it } from 'vitest'
import { InMemoryPlatformAdminAccess } from '../auth/fakes.js'
import type { ExecutionContext } from '../context.js'
import { InMemoryPartnerApplicationRepository } from './fakes.js'
import {
  getMyPartnerCommission,
  listPartnerCommissions,
  recordPartnerPayout,
} from './partner-commission.js'

/** A comissao do Parceiro — NR-279: quem ve, quem registra e quanto cabe. */

const ADMIN = 'user-admin'

async function cenario() {
  const partners = new InMemoryPartnerApplicationRepository()
  const platformAdmin = new InMemoryPlatformAdminAccess({ aoEntrar: () => {}, aoSair: () => {} })
  platformAdmin.tornarSuperAdmin(ADMIN)
  const { partnerId } = await partners.submit({
    ownerUserId: 'dono-1',
    ownerCompanyId: 'empresa-1',
    pixKey: '41999990000',
    pixKeyType: 'PHONE',
    message: 'Quero divulgar.',
    couponCode: 'JOAO10',
  })
  return { deps: { partners, platformAdmin }, partners, partnerId }
}

const ctx = (companyId: string) => ({ companyId, now: new Date() }) as ExecutionContext

describe('comissao do Parceiro — NR-279', () => {
  it('quem nao e Super Admin nao ve nem registra', async () => {
    const { deps, partnerId } = await cenario()
    await expect(listPartnerCommissions(deps, 'user-comum')).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    await expect(
      recordPartnerPayout(deps, 'user-comum', partnerId, { payoutId: 'r1', amountCents: 1 }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })

  it('o Parceiro so ve comissao depois de aprovado, e so a dele', async () => {
    const { deps, partners, partnerId } = await cenario()
    expect(await getMyPartnerCommission(deps, ctx('empresa-1'))).toBeUndefined()

    await partners.review({
      reviewedBy: ADMIN,
      partnerId,
      decision: 'approve',
      note: undefined,
    })
    partners.ganhos.set(partnerId, { referredCount: 2, earnedCents: 4539 })

    expect(await getMyPartnerCommission(deps, ctx('empresa-1'))).toMatchObject({
      referredCount: 2,
      earnedCents: 4539,
      balanceCents: 4539,
    })
    expect(await getMyPartnerCommission(deps, ctx('empresa-2'))).toBeUndefined()
  })

  it('o repasse baixa o saldo, e o mesmo pedido de novo nao paga duas vezes', async () => {
    const { deps, partners, partnerId } = await cenario()
    await partners.review({ reviewedBy: ADMIN, partnerId, decision: 'approve', note: undefined })
    partners.ganhos.set(partnerId, { referredCount: 1, earnedCents: 1869 })

    const repasse = { payoutId: 'r1', amountCents: 1000 }
    await recordPartnerPayout(deps, ADMIN, partnerId, repasse)
    await recordPartnerPayout(deps, ADMIN, partnerId, repasse)

    const [linha] = await listPartnerCommissions(deps, ADMIN)
    expect(linha).toMatchObject({ paidCents: 1000, balanceCents: 869 })

    await expect(
      recordPartnerPayout(deps, ADMIN, partnerId, { payoutId: 'r2', amountCents: 870 }),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
  })
})
