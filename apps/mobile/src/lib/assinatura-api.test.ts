import {
  PLANOS,
  podeEscrever as doContrato,
  subscriptionInvoiceStatusSchema,
  subscriptionNoticeKindSchema,
  subscriptionPlansOutputSchema,
  subscriptionStatusSchema,
} from '@na-regua/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  Assinatura,
  AvisoDaMensalidade,
  EstadoDaAssinatura,
  Fatura,
  PaginaDePlanos,
  SituacaoDaFatura,
} from './assinatura-api'

/* `./api` puxa o armazenamento do aparelho, que nao existe no Node. */
vi.mock('./api', () => ({ chamarApi: vi.fn() }))

const { chamarApi } = await import('./api')
const {
  carregarAssinatura,
  carregarFatura,
  carregarPlanos,
  planoDaLoja,
  reaisDeCentavos,
  resumoDaFatura,
  contarPorGrupo,
  dataQueImporta,
  ESTADOS_DA_ASSINATURA,
  estaNoGrupo,
  podeEscrever,
  resumoDaAssinatura,
  SEM_ASSINATURA,
  textoDoAviso,
  consequenciaDeCancelar,
  funcionaAte,
} = await import('./assinatura-api')

const assinatura = (over: Partial<Assinatura>): Assinatura => ({
  companyId: 'c1',
  planCode: 'plano-unico',
  status: 'active',
  trialEndsAt: null,
  currentPeriodEndsAt: null,
  couponId: null,
  restrictedAt: null,
  cancelledAt: null,
  nextDueDate: null,
  ...over,
})

describe('podeEscrever (NR-216)', () => {
  it('tem os mesmos cinco estados do contrato', () => {
    expect([...ESTADOS_DA_ASSINATURA]).toEqual(subscriptionStatusSchema.options)
  })

  it('responde igual ao contrato em todos os estados', () => {
    for (const s of subscriptionStatusSchema.options) {
      expect(podeEscrever(s), s).toBe(doContrato(s))
    }
  })

  it('atrasada ainda escreve; sem assinatura tambem', () => {
    expect(podeEscrever('overdue')).toBe(true)
    expect(podeEscrever(null)).toBe(true)
    expect(podeEscrever('restricted')).toBe(false)
  })
})

describe('resumoDaAssinatura', () => {
  it('sem assinatura: liberado, e diz que a cobranca nao comecou', () => {
    expect(resumoDaAssinatura(SEM_ASSINATURA)).toMatchObject({
      rotulo: 'Liberado',
      tom: 'positive',
    })
  })

  it('atrasada mostra o vencimento sem andar um dia por causa do fuso', () => {
    const r = resumoDaAssinatura({
      status: 'overdue',
      canWrite: true,
      subscription: assinatura({ status: 'overdue', nextDueDate: '2026-11-05' }),
    })
    expect(r.rotulo).toBe('Pagamento atrasado')
    expect(r.detalhe).toContain('05/11/2026')
    expect(r.tom).toBe('warning')
  })

  it('restrita diz desde quando e que os dados continuam salvos', () => {
    const r = resumoDaAssinatura({
      status: 'restricted',
      canWrite: false,
      subscription: assinatura({ status: 'restricted', restrictedAt: '2026-11-10T15:00:00.000Z' }),
    })
    expect(r).toMatchObject({ rotulo: 'Acesso restrito', tom: 'negative' })
    expect(r.detalhe).toContain('10/11/2026')
    expect(r.detalhe).toContain('dados continuam salvos')
  })

  it('cada estado tem um rotulo', () => {
    for (const s of ESTADOS_DA_ASSINATURA) {
      const r = resumoDaAssinatura({
        status: s,
        canWrite: podeEscrever(s),
        subscription: assinatura({ status: s }),
      })
      expect(r.rotulo.length, s).toBeGreaterThan(0)
    }
  })
})

describe('grupos da plataforma', () => {
  const estados: (EstadoDaAssinatura | null)[] = [
    'overdue',
    'restricted',
    'trial',
    'active',
    'active',
    'cancelled',
    null,
    null,
  ]

  it('inadimplentes = atrasada + restrita', () => {
    expect(estaNoGrupo('overdue', 'inadimplentes')).toBe(true)
    expect(estaNoGrupo('restricted', 'inadimplentes')).toBe(true)
    expect(estaNoGrupo('active', 'inadimplentes')).toBe(false)
    expect(estaNoGrupo(null, 'inadimplentes')).toBe(false)
  })

  it('conta cada grupo', () => {
    expect(contarPorGrupo(estados)).toEqual({
      todas: 8,
      inadimplentes: 2,
      trial: 1,
      active: 2,
      cancelled: 1,
      sem: 2,
    })
  })

  it('a data que importa muda com o estado', () => {
    const base = { trialEndsAt: null, nextDueDate: '2026-11-05', restrictedAt: null }
    expect(dataQueImporta({ ...base, subscriptionStatus: 'overdue' })).toBe('venceu em 05/11/2026')
    expect(dataQueImporta({ ...base, subscriptionStatus: 'active' })).toBe('vence em 05/11/2026')
    expect(dataQueImporta({ ...base, subscriptionStatus: null })).toBeNull()
  })
})

describe('carregarAssinatura', () => {
  beforeEach(() => vi.mocked(chamarApi).mockReset())

  it('le GET /assinatura e devolve a situacao', async () => {
    vi.mocked(chamarApi).mockResolvedValue({ ok: true, dados: SEM_ASSINATURA } as never)
    expect(await carregarAssinatura()).toEqual({ ok: true, dados: SEM_ASSINATURA })
    expect(chamarApi).toHaveBeenCalledWith('/assinatura')
  })

  it('repassa a mensagem do servidor quando falha', async () => {
    vi.mocked(chamarApi).mockResolvedValue({ ok: false, message: 'Sem conexão.' } as never)
    expect(await carregarAssinatura()).toEqual({ ok: false, erro: 'Sem conexão.' })
  })
})

describe('planos e fatura da mensalidade (NR-063, NR-075)', () => {
  beforeEach(() => vi.mocked(chamarApi).mockReset())

  /* O que o servidor devolve tem que caber nos tipos daqui. */
  const pagina: PaginaDePlanos = subscriptionPlansOutputSchema.parse({
    available: true,
    plans: PLANOS,
    subscription: null,
    signupCoupon: { code: 'PARCEIRO30', discountPercent: 30 },
  }) as PaginaDePlanos

  it('as situacoes da fatura sao as do contrato', () => {
    const daqui: SituacaoDaFatura[] = ['pending', 'overdue', 'paid', 'cancelled']
    expect(daqui).toEqual(subscriptionInvoiceStatusSchema.options)
  })

  it('le os planos em GET /assinatura/planos', async () => {
    vi.mocked(chamarApi).mockResolvedValue({ ok: true, dados: pagina } as never)
    expect(await carregarPlanos()).toEqual({ ok: true, dados: pagina })
    expect(chamarApi).toHaveBeenCalledWith('/assinatura/planos')
  })

  it('le a fatura em GET /assinatura/fatura e repassa o erro', async () => {
    vi.mocked(chamarApi).mockResolvedValue({ ok: true, dados: { invoice: null } } as never)
    expect(await carregarFatura()).toEqual({ ok: true, dados: null })
    expect(chamarApi).toHaveBeenCalledWith('/assinatura/fatura')
    vi.mocked(chamarApi).mockResolvedValue({ ok: false, message: 'Asaas fora.' } as never)
    expect(await carregarFatura()).toEqual({ ok: false, erro: 'Asaas fora.' })
  })

  it('plano da loja: nenhum ate escolher; depois o do servidor', () => {
    expect(planoDaLoja(pagina)).toBeNull()
    /* Em teste sem plano escolhido: a linha existe, mas sem vencimento. */
    const emTeste = {
      ...pagina,
      subscription: assinatura({ status: 'trial', planCode: 'completo' }),
    }
    expect(planoDaLoja(emTeste)).toBeNull()
    const escolhido = {
      ...pagina,
      subscription: assinatura({ planCode: 'sem-nota', nextDueDate: '2027-01-05' }),
    }
    expect(planoDaLoja(escolhido)?.monthlyPriceCents).toBe(6900)
  })

  it('reais a partir de centavos', () => {
    expect(reaisDeCentavos(8900).replace(/\s/gu, ' ')).toBe('R$ 89,00')
  })

  it('resumo da fatura: atrasada avisa, em aberto diz o vencimento', () => {
    const f: Fatura = {
      invoiceId: 'pay_1',
      amountCents: 7900,
      dueDate: '2027-01-05',
      status: 'overdue',
      pix: null,
    }
    expect(resumoDaFatura(f)).toMatchObject({ tom: 'warning' })
    expect(resumoDaFatura(f).titulo).toContain('venceu em 05/01/2027')
    expect(resumoDaFatura({ ...f, status: 'pending' }).titulo).toContain('vence em 05/01/2027')
  })
})

describe('o aviso de hoje — RF-111, RF-116, NR-262', () => {
  const comAviso = (
    notice: AvisoDaMensalidade | null,
    over: Partial<Assinatura> = {},
    status: EstadoDaAssinatura = 'trial',
  ) =>
    textoDoAviso({
      subscription: assinatura({ status, ...over }),
      status,
      canWrite: status !== 'restricted',
      notice,
    })

  it('escreve uma frase para TODO aviso que o servidor pode mandar', () => {
    for (const kind of subscriptionNoticeKindSchema.options) {
      const t = comAviso(
        { kind, date: '2027-01-20', daysLeft: 5 },
        { nextDueDate: '2027-01-06' },
        'overdue',
      )
      expect(t?.titulo.length, kind).toBeGreaterThan(5)
      expect(t?.detalhe, kind).not.toMatch(/undefined|null|NaN/u)
    }
  })

  it('fala de prazo perto como gente: hoje, amanhã, ou a data', () => {
    const teste = (daysLeft: number) =>
      comAviso({ kind: 'trial_ending', date: '2027-01-06', daysLeft })?.titulo
    expect(teste(0)).toBe('Seu teste grátis acaba hoje')
    expect(teste(1)).toBe('Seu teste grátis acaba amanhã')
    expect(teste(4)).toBe('Seu teste grátis acaba em 06/01/2027')
  })

  it('no atraso diz desde quando e ate quando a loja funciona', () => {
    const t = comAviso(
      { kind: 'overdue', date: '2027-01-20', daysLeft: 13 },
      { nextDueDate: '2027-01-06' },
      'overdue',
    )
    expect(t?.detalhe).toBe('Venceu em 06/01/2027. A loja continua funcionando até 20/01/2027.')
  })

  /* Google e Apple reprovam o app que manda comprar fora da loja deles. */
  it('nenhuma frase manda escolher plano, pagar ou ir ao site', () => {
    const proibido = /site|escolh|pague|pagar|assine|contrat|pix/iu
    const fatura = { invoiceId: 'pay_1', amountCents: 7900, dueDate: '2027-01-05', pix: null }
    const frases = [
      ...subscriptionNoticeKindSchema.options.flatMap((kind) =>
        [null, '2027-01-06'].map((nextDueDate) =>
          comAviso({ kind, date: '2027-01-20', daysLeft: 2 }, { nextDueDate }, 'overdue'),
        ),
      ),
      ...(['pending', 'overdue', 'paid'] as const).map((status) =>
        resumoDaFatura({ ...fatura, status } as Fatura),
      ),
    ]
    for (const t of frases) expect(`${t?.titulo} ${t?.detalhe}`).not.toMatch(proibido)
  })

  it('sem aviso, em dia ou em teste nao mostra nada', () => {
    expect(comAviso(null)).toBeNull()
    expect(textoDoAviso(SEM_ASSINATURA)).toBeNull()
  })

  it('servidor antigo, sem o campo: a loja atrasada continua avisada', () => {
    const t = textoDoAviso({
      subscription: assinatura({ status: 'overdue', nextDueDate: '2027-01-06' }),
      status: 'overdue',
      canWrite: true,
    })
    expect(t?.titulo).toBe('Pagamento atrasado')
  })
})

describe('cancelar a mensalidade — NR-305', () => {
  const pediu = { cancelledAt: '2026-12-10T15:00:00.000Z' }

  it('quem pediu ve ate quando a loja funciona; quem nao pediu ou ja encerrou, nao', () => {
    const fim = { ...pediu, currentPeriodEndsAt: '2026-12-20T23:59:59.999Z' }
    expect(funcionaAte(assinatura(fim))).toBe('20/12/2026')
    expect(funcionaAte(assinatura({ nextDueDate: '2026-12-20' }))).toBeNull()
    expect(funcionaAte(assinatura({ ...fim, status: 'cancelled' }))).toBeNull()
    expect(funcionaAte(null)).toBeNull()

    const a = assinatura(fim)
    expect(resumoDaAssinatura({ subscription: a, status: a.status, canWrite: true })).toEqual({
      rotulo: 'Cancelada',
      detalhe: 'a loja funciona até 20/12/2026 · não haverá nova cobrança',
      tom: 'warning',
    })
  })

  it('diz o que acontece antes de confirmar, conforme o que ja foi pago', () => {
    expect(consequenciaDeCancelar(assinatura({ nextDueDate: '2026-12-20' }))).toContain(
      'funciona até 20/12/2026, o fim do período que você já pagou',
    )
    expect(
      consequenciaDeCancelar(
        assinatura({ status: 'trial', trialEndsAt: '2026-12-15T15:00:00.000Z' }),
      ),
    ).toContain('Nada será cobrado')
    for (const status of ['overdue', 'restricted'] as const) {
      expect(consequenciaDeCancelar(assinatura({ status, nextDueDate: '2026-12-01' }))).toContain(
        'deixa de registrar vendas e lançamentos agora',
      )
    }
  })
})
