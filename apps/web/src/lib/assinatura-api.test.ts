import {
  PLANOS,
  podeEscrever as doContrato,
  subscriptionNoticeKindSchema,
  subscriptionStatusSchema,
} from '@na-regua/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  contarPorGrupo,
  dataQueImporta,
  ESTADOS_DA_ASSINATURA,
  estaNoGrupo,
  podeEscrever,
  resumoDaAssinatura,
  SEM_ASSINATURA,
  textoDoAviso,
  type Assinatura,
  type AvisoDaMensalidade,
  type EstadoDaAssinatura,
  assinarPlano,
  previaDoCupom,
  reaisDeCentavos,
  type CodigoDoPlano,
  consequenciaDeCancelar,
  funcionaAte,
} from './assinatura-api'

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

describe('recarregarAssinatura (store do painel)', () => {
  const resposta = (status: number, corpo: unknown = {}) =>
    ({ status, ok: status >= 200 && status < 300, json: async () => corpo }) as Response

  const restrita = {
    subscription: assinatura({ status: 'restricted' }),
    status: 'restricted',
    canWrite: false,
  }

  it('le do servidor, mantem o ultimo valor numa falha e zera sem loja ativa', async () => {
    const { vi } = await import('vitest')
    const store = await import('./subscription-store')
    const fetchFalso = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetchFalso)

    fetchFalso.mockResolvedValueOnce(resposta(200, restrita))
    expect((await store.recarregarAssinatura()).status).toBe('restricted')

    /* Falha de rede e 500: continua restrita — nao desbloqueia por oscilar. */
    fetchFalso.mockRejectedValueOnce(new TypeError('rede caiu'))
    expect((await store.recarregarAssinatura()).status).toBe('restricted')
    fetchFalso.mockResolvedValueOnce(resposta(500))
    expect((await store.recarregarAssinatura()).canWrite).toBe(false)

    /* Saiu da loja (401): nada a restringir. */
    fetchFalso.mockResolvedValueOnce(resposta(401))
    expect(await store.recarregarAssinatura()).toEqual(SEM_ASSINATURA)
    expect(store.getSubscriptionSnapshot()).toEqual(SEM_ASSINATURA)

    vi.unstubAllGlobals()
  })

  it('vale a ultima leitura pedida, mesmo que a anterior volte depois', async () => {
    const { vi } = await import('vitest')
    const store = await import('./subscription-store')
    const fetchFalso = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetchFalso)

    let soltarAntiga: (r: Response) => void = () => undefined
    fetchFalso.mockReturnValueOnce(new Promise<Response>((ok) => (soltarAntiga = ok)))
    fetchFalso.mockResolvedValueOnce(resposta(200, restrita))

    const antiga = store.recarregarAssinatura()
    const nova = store.recarregarAssinatura()
    await nova
    /* A antiga (sem loja ativa) volta por ultimo: nao pode apagar a restrita. */
    soltarAntiga(resposta(401))
    await antiga

    expect(store.getSubscriptionSnapshot().status).toBe('restricted')
    vi.unstubAllGlobals()
  })
})

describe('planos e mensalidade — NR-063, NR-075', () => {
  const respostas: Response[] = []
  const pedidos: { url: string; init?: RequestInit }[] = []

  beforeEach(() => {
    respostas.length = 0
    pedidos.length = 0
    vi.stubGlobal(
      'fetch',
      vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async (url, init) => {
        pedidos.push({ url, ...(init === undefined ? {} : { init }) })
        return respostas.shift() ?? Response.json({})
      }),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('os codigos e precos daqui sao os do contrato', () => {
    /* Os tipos sao locais (o Next nao resolve o pacote); o teste e a amarra. */
    const codigos: CodigoDoPlano[] = ['completo', 'uma-nota', 'sem-nota']
    expect(PLANOS.map((p) => p.code)).toEqual(codigos)
  })

  it('assinar sem cupom nao manda o campo vazio', async () => {
    respostas.push(Response.json({ subscription: { planCode: 'completo' } }))
    await assinarPlano('completo', '   ')
    expect(JSON.parse(String(pedidos[0]?.init?.body))).toEqual({ planCode: 'completo' })
  })

  it('assinar com cupom manda o codigo', async () => {
    respostas.push(Response.json({ subscription: { planCode: 'uma-nota' } }))
    await assinarPlano('uma-nota', 'PARCEIRO10')
    expect(JSON.parse(String(pedidos[0]?.init?.body))).toEqual({
      planCode: 'uma-nota',
      couponCode: 'PARCEIRO10',
    })
  })

  it('a recusa traz a mensalidade que o servidor escreveu', async () => {
    respostas.push(
      Response.json(
        { error: { code: 'UNAVAILABLE', message: 'A cobrança ainda não está ligada.' } },
        { status: 503 },
      ),
    )
    await expect(assinarPlano('completo')).rejects.toThrow('A cobrança ainda não está ligada.')
  })

  it('a previa do cupom pede o plano certo', async () => {
    respostas.push(
      Response.json({ status: 'rejected', rejection: { code: 'expired', message: 'x' } }),
    )
    await previaDoCupom(' parceiro10 ', 'sem-nota')
    expect(pedidos[0]?.url).toBe('/api/assinatura/cupom/parceiro10?plano=sem-nota')
  })

  it('reais a partir de centavos', () => {
    expect(reaisDeCentavos(8900).replace(/\s/g, ' ')).toBe('R$ 89,00')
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

  it('bloqueada sem nunca ter escolhido plano e mandada escolher, e nao pagar', () => {
    const t = comAviso({ kind: 'restricted', date: null, daysLeft: 0 }, {}, 'restricted')
    expect([t?.acao, t?.urgente]).toEqual(['Escolher plano', true])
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
