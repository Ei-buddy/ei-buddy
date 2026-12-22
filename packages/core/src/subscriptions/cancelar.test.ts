import type {
  CompanyOutput,
  CreateSubscriptionRequest,
  SettledInvoice,
  Subscription,
  SubscriptionEvent,
} from '@na-regua/contracts'
import { describe, expect, it } from 'vitest'
import type { ExecutionContext } from '../context.js'
import type { CouponRedemption } from '../ports/coupon-repository.js'
import { assinar } from './assinar.js'
import { cancelarAssinatura } from './cancelar.js'
import type { PoliticaDeAssinatura } from './estado.js'
import { InMemorySubscriptionRepository } from './fakes.js'
import { getSubscription } from './get-subscription.js'
import { handleSubscriptionEvent } from './handle-subscription-event.js'
import { sweepSubscription } from './sweep-subscription.js'

const POLITICA: PoliticaDeAssinatura = {
  diasDeTeste: 16,
  diasDeAvisoDoFimDoTeste: 6,
  diasDeTolerancia: 8,
}
const EMPRESA = '11111111-1111-4111-8111-111111111111'

const ctx = (dia = '2026-12-10', over: Partial<ExecutionContext> = {}): ExecutionContext =>
  ({
    companyId: EMPRESA,
    userId: 'dono',
    role: 'owner',
    channel: 'app',
    now: new Date(`${dia}T15:00:00.000Z`),
    ...over,
  }) as ExecutionContext

const PAGA: SettledInvoice = {
  invoiceId: 'pay_1',
  amountCents: 8900,
  dueDate: '2026-11-20',
  paidOn: '2026-11-19',
  refunded: false,
}

const CUPOM: CouponRedemption = {
  couponId: '33333333-3333-4333-8333-333333333333',
  code: 'PARCEIRO',
  discountPercent: 50,
}

async function loja(
  over: Partial<Subscription>,
  opcoes: { vinculo?: boolean; pagas?: SettledInvoice[]; cupom?: CouponRedemption } = {},
) {
  const subscriptions = new InMemorySubscriptionRepository()
  const pedidos: CreateSubscriptionRequest[] = []
  const descontos: number[] = []
  const canceladas: string[] = []
  const estado = { foraDoAr: false }
  let numero = 1
  if (opcoes.vinculo !== false) {
    subscriptions.semear(base({}))
    await subscriptions.linkToProvider({
      companyId: EMPRESA,
      planCode: 'completo',
      providerSubscriptionId: 'sub_1',
      providerStatus: 'ACTIVE',
      nextDueDate: '2026-12-20',
      couponId: null,
      updatedAt: ctx().now,
    })
  }
  subscriptions.semear(base(over))
  const deps = {
    subscriptions,
    politica: POLITICA,
    companies: {
      findById: async () =>
        ({
          legalName: 'Loja LTDA',
          tradeName: 'Loja',
          cnpj: '11222333000181',
          email: 'a@b.com',
          phone: '41999990000',
        }) as unknown as CompanyOutput,
    },
    coupons: {
      lookup: async () => undefined,
      recordRedemption: async () => undefined,
      redemptionOf: async () => opcoes.cupom,
    },
    provider: {
      ensureCustomer: async () => 'cus_1',
      createSubscription: async (r: CreateSubscriptionRequest) => {
        pedidos.push(r)
        numero += 1
        return {
          providerSubscriptionId: `sub_${numero}`,
          externalReference: r.externalReference,
          providerStatus: 'ACTIVE',
          nextDueDate: r.firstDueDate,
        }
      },
      discountFirstInvoice: async (_sub: string, finalCents: number) => {
        descontos.push(finalCents)
      },
      changePlan: async () => undefined,
      openInvoice: async () => null,
      settledInvoices: async () => opcoes.pagas ?? [],
      cancelSubscription: async (r: { providerSubscriptionId: string }) => {
        if (estado.foraDoAr) throw new Error('provedor fora do ar')
        canceladas.push(r.providerSubscriptionId)
      },
    },
  }
  const ler = async () => (await subscriptions.findByCompany(EMPRESA))!
  return { deps, subscriptions, pedidos, descontos, canceladas, estado, ler }
}

const base = (over: Partial<Subscription>): Subscription => ({
  companyId: EMPRESA,
  planCode: 'completo',
  status: 'active',
  trialEndsAt: null,
  currentPeriodEndsAt: null,
  couponId: null,
  restrictedAt: null,
  cancelledAt: null,
  nextDueDate: '2026-12-20',
  ...over,
})

const removida = (): SubscriptionEvent =>
  ({
    type: 'subscription.cancelled',
    providerSubscriptionId: 'sub_1',
    externalReference: EMPRESA,
    amountCents: 8900,
    failureReason: null,
    occurredAt: '2026-12-10T15:00:03.000Z',
  }) as SubscriptionEvent

describe('cancelar a mensalidade — RF-152, NR-305', () => {
  it('em dia: para de cobrar agora, e a loja funciona ate o fim do periodo pago', async () => {
    const l = await loja({}, { pagas: [PAGA] })

    const r = await cancelarAssinatura(l.deps, ctx())

    expect(l.canceladas).toEqual(['sub_1'])
    expect(r).toMatchObject({
      status: 'active',
      cancelledAt: '2026-12-10T15:00:00.000Z',
      currentPeriodEndsAt: '2026-12-20T23:59:59.999Z',
      nextDueDate: null,
    })
    expect(await l.subscriptions.providerSubscriptionIdOf(EMPRESA)).toBeNull()

    /* No ultimo dia ainda lanca; no seguinte, encerra, com a data do pedido. */
    await sweepSubscription(l.deps, ctx('2026-12-20'))
    expect((await getSubscription(l.deps, ctx('2026-12-20'))).podeLancar).toBe(true)
    await sweepSubscription(l.deps, ctx('2026-12-21'))
    expect(await l.ler()).toMatchObject({
      status: 'cancelled',
      cancelledAt: '2026-12-10T15:00:00.000Z',
    })
    expect((await getSubscription(l.deps, ctx('2026-12-21'))).podeLancar).toBe(false)
  })

  it('o aviso "assinatura removida" do proprio provedor nao tira o mes pago', async () => {
    const l = await loja({})
    /* O aviso chega enquanto o pedido ainda esta sendo feito. */
    const original = l.deps.provider.cancelSubscription
    l.deps.provider.cancelSubscription = async (r) => {
      await original(r)
      await handleSubscriptionEvent(l.deps, removida())
    }

    await cancelarAssinatura(l.deps, ctx())
    await handleSubscriptionEvent(l.deps, removida())

    expect(await l.ler()).toMatchObject({ status: 'active', nextDueDate: null })
  })

  it('em teste, com plano escolhido: usa ate o fim do teste e nao recebe "escolha um plano"', async () => {
    const l = await loja({ status: 'trial', trialEndsAt: '2026-12-15T23:59:59.999Z' })

    expect(await cancelarAssinatura(l.deps, ctx())).toMatchObject({
      status: 'trial',
      currentPeriodEndsAt: '2026-12-15T23:59:59.999Z',
    })
    expect((await getSubscription(l.deps, ctx('2026-12-14'))).aviso).toBeNull()
    await sweepSubscription(l.deps, ctx('2026-12-16'))
    expect((await l.ler()).status).toBe('cancelled')
  })

  it.each(['overdue', 'restricted'] as const)('%s encerra na hora, sem cobrar', async (status) => {
    const l = await loja({
      status,
      nextDueDate: '2026-12-01',
      restrictedAt: status === 'restricted' ? '2026-12-09T00:00:00.000Z' : null,
    })

    expect(await cancelarAssinatura(l.deps, ctx())).toMatchObject({
      status: 'cancelled',
      nextDueDate: null,
      restrictedAt: null,
    })
    expect(l.canceladas).toEqual(['sub_1'])
  })

  it('provedor fora do ar: a loja volta ao que era, e nao parece cancelada', async () => {
    const l = await loja({ status: 'restricted', restrictedAt: '2026-12-09T00:00:00.000Z' })
    const antes = await l.ler()
    l.estado.foraDoAr = true

    await expect(cancelarAssinatura(l.deps, ctx())).rejects.toThrow('fora do ar')

    expect(await l.ler()).toEqual(antes)
    expect(await l.subscriptions.providerSubscriptionIdOf(EMPRESA)).toBe('sub_1')
  })

  it('pedido que parou no meio e terminado pela varredura: ninguem e cobrado depois de cancelar', async () => {
    const l = await loja({
      cancelledAt: '2026-12-10T15:00:00.000Z',
      currentPeriodEndsAt: '2026-12-20T23:59:59.999Z',
    })

    await sweepSubscription(l.deps, ctx('2026-12-11'))

    expect(l.canceladas).toEqual(['sub_1'])
    expect(await l.ler()).toMatchObject({ status: 'active', nextDueDate: null })
  })

  it('cancelar de novo nao e erro nem muda a data', async () => {
    const l = await loja({})
    const primeira = await cancelarAssinatura(l.deps, ctx())
    expect(await cancelarAssinatura(l.deps, ctx('2026-12-12'))).toEqual(primeira)
    expect(l.canceladas).toEqual(['sub_1'])
  })

  it('so o dono cancela; sem plano escolhido nao ha o que cancelar', async () => {
    const l = await loja({})
    await expect(
      cancelarAssinatura(l.deps, ctx('2026-12-10', { role: 'staff' })),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })

    const semPlano = await loja({ status: 'trial', nextDueDate: null }, { vinculo: false })
    await expect(cancelarAssinatura(semPlano.deps, ctx())).rejects.toMatchObject({
      code: 'CONFLICT',
    })
    expect(semPlano.canceladas).toEqual([])
  })

  it('as mensalidades pagas sao guardadas antes de soltar o vinculo', async () => {
    const l = await loja({}, { pagas: [PAGA] })
    await cancelarAssinatura(l.deps, ctx())
    expect([...l.subscriptions.pagas.get(EMPRESA)!.keys()]).toEqual(['pay_1'])
  })
})

describe('voltar depois de cancelar — NR-305', () => {
  it('antes do fim: a nova recorrencia so vence quando o periodo pago acaba', async () => {
    const l = await loja({}, { pagas: [PAGA] })
    await cancelarAssinatura(l.deps, ctx())

    const r = await assinar(l.deps, ctx('2026-12-12'), { planCode: 'completo' })

    expect(l.pedidos.map((p) => p.firstDueDate)).toEqual(['2026-12-20'])
    expect(r).toMatchObject({
      status: 'active',
      cancelledAt: null,
      currentPeriodEndsAt: null,
      nextDueDate: '2026-12-20',
    })
  })

  it('depois de encerrada: vence hoje, e o acesso volta com o pagamento, e nao com o clique', async () => {
    const l = await loja({ status: 'overdue', nextDueDate: '2026-12-01' })
    await cancelarAssinatura(l.deps, ctx())

    const r = await assinar(l.deps, ctx('2026-12-30'), { planCode: 'uma-nota' })

    expect(l.pedidos.map((p) => p.firstDueDate)).toEqual(['2026-12-30'])
    expect(r).toMatchObject({ status: 'restricted', cancelledAt: null, planCode: 'uma-nota' })
    const pago = await handleSubscriptionEvent(l.deps, {
      ...removida(),
      type: 'subscription.paid',
      providerSubscriptionId: 'sub_2',
      dueDate: '2026-12-30',
    } as SubscriptionEvent)
    expect(pago.status).toBe('active')
  })

  it('o desconto do cupom nao se repete a cada cancelamento', async () => {
    const l = await loja({ couponId: CUPOM.couponId }, { pagas: [PAGA], cupom: CUPOM })
    await cancelarAssinatura(l.deps, ctx())
    await assinar(l.deps, ctx(), { planCode: 'completo' })
    expect(l.descontos).toEqual([])

    /* Nem na terceira vez: o cupom continua anotado na assinatura. */
    await cancelarAssinatura(l.deps, ctx())
    await assinar(l.deps, ctx(), { planCode: 'completo' })
    expect(l.descontos).toEqual([])
    await cancelarAssinatura(l.deps, ctx())
    await expect(
      assinar(l.deps, ctx(), { planCode: 'completo', couponCode: 'PARCEIRO' }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
  })

  it('quem cancelou antes de pagar ainda tem o desconto', async () => {
    const l = await loja(
      { status: 'trial', trialEndsAt: '2026-12-15T23:59:59.999Z', couponId: CUPOM.couponId },
      { cupom: CUPOM },
    )
    await cancelarAssinatura(l.deps, ctx())
    await assinar(l.deps, ctx(), { planCode: 'completo' })
    expect(l.descontos).toHaveLength(1)
  })
})
