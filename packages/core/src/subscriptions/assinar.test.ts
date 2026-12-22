import type {
  CompanyOutput,
  CouponLookup,
  CreateSubscriptionRequest,
  EnsureCustomerRequest,
  ProviderInvoice,
  Subscription,
  SubscriptionInvoiceStatus,
} from '@na-regua/contracts'
import { describe, expect, it } from 'vitest'
import { AppError } from '../app-error.js'
import type { ExecutionContext } from '../context.js'
import type { CouponRedemption } from '../ports/coupon-repository.js'
import { assinar, faturaEmAberto, situacaoDaFatura } from './assinar.js'
import { umMesDepois, vencimentoDepoisDeAtrasar, vencimentoDepoisDePagar } from './vencimento.js'
import type { PoliticaDeAssinatura } from './estado.js'
import { InMemorySubscriptionRepository } from './fakes.js'

/*
 * Numeros de TESTE para a politica — os reais vem do ambiente (QST-002).
 */
const POLITICA: PoliticaDeAssinatura = {
  diasDeTeste: 16,
  diasDeAvisoDoFimDoTeste: 6,
  diasDeTolerancia: 8,
}

const EMPRESA = '11111111-1111-4111-8111-111111111111'
const HOJE = new Date('2026-12-10T15:00:00.000Z')

const ctx = (over: Partial<ExecutionContext> = {}): ExecutionContext =>
  ({
    companyId: EMPRESA,
    userId: '22222222-2222-4222-8222-222222222222',
    role: 'owner',
    channel: 'app',
    now: HOJE,
    ...over,
  }) as ExecutionContext

const EMPRESA_CADASTRADA = {
  id: EMPRESA,
  legalName: 'Loja da Claudia LTDA',
  tradeName: 'Loja da Claudia',
  cnpj: '11.222.333/0001-81',
  email: 'loja@exemplo.com.br',
  phone: '(41) 99999-0000',
} as unknown as CompanyOutput

/** O provedor, em memoria, guardando cada pedido para o teste ler. */
function provedorFalso() {
  const pedidos: CreateSubscriptionRequest[] = []
  const clientes: EnsureCustomerRequest[] = []
  const descontos: { sub: string; finalCents: number }[] = []
  const trocas: { sub: string; planCode: string; amountCents: number }[] = []
  const situacoes = new Map<string, SubscriptionInvoiceStatus>()
  let fatura: ProviderInvoice | null = null
  /** O vencimento da fatura consultada. */
  const vencimento = '2026-12-20'
  return {
    pedidos,
    clientes,
    descontos,
    trocas,
    situacoes,
    definirFatura: (f: ProviderInvoice | null) => {
      fatura = f
    },
    provider: {
      ensureCustomer: async (r: EnsureCustomerRequest) => {
        clientes.push(r)
        return 'cus_1'
      },
      createSubscription: async (r: CreateSubscriptionRequest) => {
        pedidos.push(r)
        return {
          providerSubscriptionId: 'sub_1',
          externalReference: r.externalReference,
          providerStatus: 'ACTIVE',
          nextDueDate: r.firstDueDate,
        }
      },
      discountFirstInvoice: async (sub: string, finalCents: number) => {
        descontos.push({ sub, finalCents })
      },
      changePlan: async (sub: string, p: { planCode: string; amountCents: number }) => {
        trocas.push({ sub, ...p })
      },
      settledInvoices: async () => [],
      cancelSubscription: async () => undefined,
      openInvoice: async () => fatura,
      invoiceStatus: async (sub: string, id: string) =>
        sub === 'sub_1' && situacoes.has(id)
          ? { status: situacoes.get(id)!, dueDate: vencimento }
          : { status: 'cancelled' as const, dueDate: null },
    },
  }
}

/** Como o banco: um resgate por empresa, com o percentual copiado. */
function cupons(lookup?: CouponLookup, doCadastro?: CouponRedemption) {
  const resgates: string[] = []
  let gravado = doCadastro
  return {
    resgates,
    repo: {
      lookup: async () => lookup,
      recordRedemption: async (code: string) => {
        if (gravado !== undefined) throw AppError.validation('Esta loja já usou um cupom.')
        resgates.push(code)
        if (lookup !== undefined) gravado = { ...lookup, code }
      },
      redemptionOf: async () => gravado,
    },
  }
}

function cenario(inicial?: Subscription, cupom?: CouponLookup, doCadastro?: CouponRedemption) {
  const subscriptions = new InMemorySubscriptionRepository()
  if (inicial) subscriptions.semear(inicial)
  const p = provedorFalso()
  const c = cupons(cupom, doCadastro)
  const deps = {
    subscriptions,
    provider: p.provider,
    companies: { findById: async () => EMPRESA_CADASTRADA },
    coupons: c.repo,
    politica: POLITICA,
  }
  return { deps, p, c, subscriptions }
}

const emTeste = (over: Partial<Subscription> = {}): Subscription => ({
  companyId: EMPRESA,
  planCode: 'completo',
  status: 'trial',
  trialEndsAt: '2026-12-20T23:59:59.999Z',
  currentPeriodEndsAt: null,
  couponId: null,
  restrictedAt: null,
  cancelledAt: null,
  nextDueDate: null,
  ...over,
})

describe('assinar — NR-063', () => {
  it('em teste, a primeira fatura vence no ultimo dia do teste, pelo preco do plano', async () => {
    const { deps, p } = cenario(emTeste())
    const r = await assinar(deps, ctx(), { planCode: 'uma-nota' })

    expect(p.pedidos).toEqual([
      {
        companyId: EMPRESA,
        customerReference: 'cus_1',
        planCode: 'uma-nota',
        amountCents: 7900,
        firstDueDate: '2026-12-20',
        /* O `company_id`: e por ele que o aviso diz de qual loja fala. */
        externalReference: EMPRESA,
        requestedAt: HOJE.toISOString(),
      },
    ])
    /* Assinar NAO ativa: continua em teste ate a fatura ser paga. */
    expect([r.status, r.planCode, r.nextDueDate]).toEqual(['trial', 'uma-nota', '2026-12-20'])
  })

  it('o cliente sai do cadastro da EMPRESA, com CNPJ e celular so em digitos', async () => {
    const { deps, p } = cenario(emTeste())
    await assinar(deps, ctx(), { planCode: 'completo' })
    expect(p.clientes).toEqual([
      {
        companyId: EMPRESA,
        name: 'Loja da Claudia',
        cpfCnpj: '11222333000181',
        email: 'loja@exemplo.com.br',
        mobilePhone: '41999990000',
      },
    ])
  })

  it('restrita (teste acabou) paga hoje', async () => {
    const { deps, p } = cenario(
      emTeste({ status: 'restricted', trialEndsAt: '2026-12-01T23:59:59.999Z' }),
    )
    await assinar(deps, ctx(), { planCode: 'sem-nota' })
    expect([p.pedidos[0]?.firstDueDate, p.pedidos[0]?.amountCents]).toEqual(['2026-12-10', 6900])
  })

  it('loja de antes da cobranca existir ganha a linha e paga hoje', async () => {
    const { deps, p, subscriptions } = cenario()
    const r = await assinar(deps, ctx(), { planCode: 'completo' })

    expect(p.pedidos[0]?.firstDueDate).toBe('2026-12-10')
    expect(r.status).toBe('trial')
    expect(await subscriptions.providerSubscriptionIdOf(EMPRESA)).toBe('sub_1')
  })

  it('o cupom vai so na primeira fatura; a recorrencia fica pelo preco cheio', async () => {
    const { deps, p, c } = cenario(emTeste(), {
      couponId: '33333333-3333-4333-8333-333333333333',
      kind: 'partner',
      referrerLabel: 'Parceiro',
      active: true,
      discountPercent: 30,
      reason: 'ok',
    })
    const r = await assinar(deps, ctx(), { planCode: 'completo', couponCode: ' parceiro30 ' })

    expect(p.pedidos[0]?.amountCents).toBe(8900)
    expect(p.descontos).toEqual([{ sub: 'sub_1', finalCents: 6230 }])
    expect(c.resgates).toEqual(['PARCEIRO30'])
    expect(r.couponId).toBe('33333333-3333-4333-8333-333333333333')
  })

  it('cupom recusado nao cria nada no provedor', async () => {
    const { deps, p } = cenario(emTeste(), {
      couponId: '33333333-3333-4333-8333-333333333333',
      kind: 'partner',
      referrerLabel: 'Parceiro',
      active: false,
      discountPercent: 30,
      reason: 'expired',
    })
    await expect(
      assinar(deps, ctx(), { planCode: 'completo', couponCode: 'velho' }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    expect([p.clientes.length, p.pedidos.length]).toEqual([0, 0])
  })

  /* NR-278: o cadastro promete o desconto e grava o resgate. */
  describe('com o cupom usado no cadastro', () => {
    const DO_CADASTRO: CouponRedemption = {
      couponId: '33333333-3333-4333-8333-333333333333',
      code: 'PARCEIRO30',
      discountPercent: 30,
    }

    it('o desconto entra na primeira fatura sem ninguem digitar de novo', async () => {
      const { deps, p, c } = cenario(emTeste(), undefined, DO_CADASTRO)
      const r = await assinar(deps, ctx(), { planCode: 'completo' })

      expect(p.pedidos[0]?.amountCents).toBe(8900)
      expect(p.descontos).toEqual([{ sub: 'sub_1', finalCents: 6230 }])
      expect(r.couponId).toBe(DO_CADASTRO.couponId)
      /* Ja estava resgatado: um segundo resgate seria recusado pelo banco. */
      expect(c.resgates).toEqual([])
    })

    it('digitar o mesmo cupom de novo tambem assina, mesmo que ele tenha vencido', async () => {
      const { deps, p } = cenario(emTeste(), undefined, DO_CADASTRO)
      await assinar(deps, ctx(), { planCode: 'completo', couponCode: ' parceiro30 ' })
      expect(p.descontos).toEqual([{ sub: 'sub_1', finalCents: 6230 }])
    })

    it('outro cupom e recusado com o motivo, antes de falar com o provedor', async () => {
      const { deps, p } = cenario(emTeste(), undefined, DO_CADASTRO)
      await expect(
        assinar(deps, ctx(), { planCode: 'completo', couponCode: 'OUTRO' }),
      ).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
        message: expect.stringContaining('PARCEIRO30') as unknown,
      })
      expect([p.clientes.length, p.pedidos.length]).toEqual([0, 0])
    })
  })

  describe('o resgate vem antes do provedor', () => {
    const VALENDO: CouponLookup = {
      couponId: '33333333-3333-4333-8333-333333333333',
      kind: 'partner',
      referrerLabel: 'Parceiro',
      active: true,
      discountPercent: 30,
      reason: 'ok',
    }

    it('a cota que acabou no meio do caminho nao deixa mensalidade criada', async () => {
      const { deps, p } = cenario(emTeste(), VALENDO)
      deps.coupons.recordRedemption = async () => {
        throw AppError.validation('Este cupom já atingiu o limite de usos.')
      }
      await expect(
        assinar(deps, ctx(), { planCode: 'completo', couponCode: 'PARCEIRO30' }),
      ).rejects.toMatchObject({ message: 'Este cupom já atingiu o limite de usos.' })
      expect([p.clientes.length, p.pedidos.length]).toEqual([0, 0])
    })

    it('o provedor caiu depois do resgate: a segunda tentativa assina com o desconto', async () => {
      const { deps, p, c } = cenario(emTeste(), VALENDO)
      const criar = deps.provider.createSubscription
      deps.provider.createSubscription = async () => {
        throw new Error('fora do ar')
      }
      const pedido = { planCode: 'completo', couponCode: 'PARCEIRO30' } as const
      await expect(assinar(deps, ctx(), pedido)).rejects.toThrow('fora do ar')

      deps.provider.createSubscription = criar
      await assinar(deps, ctx(), pedido)
      expect(p.descontos).toEqual([{ sub: 'sub_1', finalCents: 6230 }])
      expect(c.resgates).toEqual(['PARCEIRO30'])
    })
  })

  it('escolher outro plano com a recorrencia ja criada TROCA, e nao cria outra', async () => {
    const { deps, p } = cenario(emTeste())
    await assinar(deps, ctx(), { planCode: 'completo' })
    const r = await assinar(deps, ctx(), { planCode: 'sem-nota' })

    expect(p.pedidos).toHaveLength(1)
    expect(p.trocas).toEqual([{ sub: 'sub_1', planCode: 'sem-nota', amountCents: 6900 }])
    expect(r.planCode).toBe('sem-nota')
  })

  it('o mesmo plano duas vezes nao faz nada na segunda', async () => {
    const { deps, p } = cenario(emTeste())
    await assinar(deps, ctx(), { planCode: 'completo' })
    await assinar(deps, ctx(), { planCode: 'completo' })
    expect([p.pedidos.length, p.trocas.length]).toEqual([1, 0])
  })

  it('so o dono escolhe o plano', async () => {
    const { deps, p } = cenario(emTeste())
    await expect(
      assinar(deps, ctx({ role: 'staff' }), { planCode: 'completo' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(p.pedidos).toHaveLength(0)
  })

  it('assinatura encerrada reabre so com o pagamento — NR-305', async () => {
    const { deps, p } = cenario(
      emTeste({ status: 'cancelled', cancelledAt: '2026-11-01T12:00:00.000Z' }),
    )
    const r = await assinar(deps, ctx(), { planCode: 'completo' })
    expect(r).toMatchObject({ status: 'restricted', cancelledAt: null, nextDueDate: '2026-12-10' })
    expect(p.pedidos).toHaveLength(1)
  })
})

describe('fatura em aberto e pagamento — NR-063', () => {
  const FATURA: ProviderInvoice = {
    invoiceId: 'pay_1',
    amountCents: 8900,
    dueDate: '2026-12-20',
    status: 'pending',
    pix: { payload: 'BRCODE', qrCodePng: 'PNG', expiresAt: null },
  }

  it('sem plano escolhido nao ha fatura, e o provedor nem e chamado', async () => {
    const { deps } = cenario(emTeste())
    expect(await faturaEmAberto(deps, ctx())).toBeNull()
  })

  it('com plano, a fatura vem do provedor com o Pix', async () => {
    const { deps, p } = cenario(emTeste())
    await assinar(deps, ctx(), { planCode: 'completo' })
    p.definirFatura(FATURA)
    expect(await faturaEmAberto(deps, ctx())).toEqual(FATURA)
  })

  it('fatura paga ativa a loja na hora, sem esperar o aviso', async () => {
    const { deps, p, subscriptions } = cenario(emTeste({ status: 'restricted' }))
    await assinar(deps, ctx(), { planCode: 'completo' })
    p.situacoes.set('pay_1', 'paid')

    expect(await situacaoDaFatura(deps, ctx(), 'pay_1')).toBe('paid')
    const gravada = await subscriptions.findByCompany(EMPRESA)
    expect([gravada?.status, gravada?.restrictedAt]).toEqual(['active', null])
    /* E o proximo vencimento ja e o do mes seguinte — NR-261. Sem isto, a tela
       diria "em dia" com o vencimento de um mes que acabou de ser pago. */
    expect(gravada?.nextDueDate).toBe('2027-01-20')
  })

  it('a tela pergunta varias vezes, e o vencimento anda uma vez so', async () => {
    const { deps, p, subscriptions } = cenario(emTeste())
    await assinar(deps, ctx(), { planCode: 'completo' })
    p.situacoes.set('pay_1', 'paid')
    for (let i = 0; i < 3; i += 1) await situacaoDaFatura(deps, ctx(), 'pay_1')
    expect((await subscriptions.findByCompany(EMPRESA))?.nextDueDate).toBe('2027-01-20')
  })

  it('fatura pendente nao muda nada', async () => {
    const { deps, p, subscriptions } = cenario(emTeste())
    await assinar(deps, ctx(), { planCode: 'completo' })
    p.situacoes.set('pay_1', 'pending')

    expect(await situacaoDaFatura(deps, ctx(), 'pay_1')).toBe('pending')
    expect((await subscriptions.findByCompany(EMPRESA))?.status).toBe('trial')
  })

  it('loja sem plano nao le fatura nenhuma — nem paga de outra loja', async () => {
    const { deps, p, subscriptions } = cenario(emTeste({ status: 'restricted' }))
    p.situacoes.set('pay_de_outra', 'paid')

    expect(await situacaoDaFatura(deps, ctx(), 'pay_de_outra')).toBe('cancelled')
    expect((await subscriptions.findByCompany(EMPRESA))?.status).toBe('restricted')
  })
})

describe('umMesDepois', () => {
  it.each([
    ['2026-11-05', '2026-12-05'],
    ['2026-12-15', '2027-01-15'],
    ['2027-01-31', '2027-02-28'],
    ['2028-01-31', '2028-02-29'],
    ['2026-08-31', '2026-09-30'],
  ])('%s -> %s', (de, para) => {
    expect(umMesDepois(de)).toBe(para)
  })
})

describe('o vencimento depois de pagar ou atrasar — NR-261', () => {
  it('pagar uma fatura antiga nao puxa o vencimento para tras', () => {
    expect(vencimentoDepoisDePagar('2027-01-05', '2026-11-05')).toBe('2027-01-05')
    expect(vencimentoDepoisDePagar('2026-11-05', '2026-11-05')).toBe('2026-12-05')
    expect(vencimentoDepoisDePagar(null, '2026-11-05')).toBe('2026-12-05')
  })

  it('quem ja devia conta da divida mais antiga', () => {
    /* Senao cada mensalidade vencida recomecaria a tolerancia, e quem mais
       deve nunca seria bloqueado. */
    expect(vencimentoDepoisDeAtrasar('2026-11-05', '2026-12-05', true)).toBe('2026-11-05')
    expect(vencimentoDepoisDeAtrasar('2026-12-05', '2026-11-05', false)).toBe('2026-11-05')
    expect(vencimentoDepoisDeAtrasar(null, '2026-11-05', true)).toBe('2026-11-05')
  })
})
