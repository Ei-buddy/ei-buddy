import type { ProviderInvoice, SettledInvoice, Subscription } from '@na-regua/contracts'
import { describe, expect, it } from 'vitest'
import type { ExecutionContext } from '../context.js'
import type { PoliticaDeAssinatura } from './estado.js'
import { InMemorySubscriptionRepository } from './fakes.js'
import { sweepSubscription } from './sweep-subscription.js'

/* Fixture, nao politica do produto: a QST-002 segue aberta. */
const POLITICA: PoliticaDeAssinatura = {
  diasDeTeste: 14,
  diasDeAvisoDoFimDoTeste: 3,
  diasDeTolerancia: 5,
}

const EMPRESA = '11111111-1111-4111-8111-111111111111'

const contexto = (hoje: string): ExecutionContext =>
  ({
    companyId: EMPRESA,
    userId: 'job',
    role: 'owner',
    channel: 'job',
    requestId: 'subscription-sweep',
    now: new Date(`${hoje}T09:00:00.000Z`),
  }) as ExecutionContext

const assinatura = (over: Partial<Subscription>): Subscription => ({
  companyId: EMPRESA,
  planCode: 'essencial',
  status: 'trial',
  trialEndsAt: null,
  currentPeriodEndsAt: null,
  couponId: null,
  restrictedAt: null,
  cancelledAt: null,
  nextDueDate: null,
  ...over,
})

const comAssinatura = (over: Partial<Subscription>) => {
  const subscriptions = new InMemorySubscriptionRepository()
  subscriptions.semear(assinatura(over))
  return { subscriptions, politica: POLITICA }
}

describe('fim do periodo de teste — RF-117', () => {
  it('restringe quando o teste venceu sem plano', async () => {
    const deps = comAssinatura({ status: 'trial', trialEndsAt: '2026-10-03T23:59:59.999Z' })

    const r = await sweepSubscription(deps, contexto('2026-10-04'))

    expect([r.status, r.mudou]).toEqual(['restricted', true])
    const gravada = await deps.subscriptions.findByCompany(EMPRESA)
    expect(gravada?.status).toBe('restricted')
    /* A tela precisa dizer desde quando, e e a varredura que sabe o momento. */
    expect(gravada?.restrictedAt).not.toBeNull()
  })

  it('o ultimo dia do teste ainda escreve', async () => {
    const deps = comAssinatura({ status: 'trial', trialEndsAt: '2026-10-03T23:59:59.999Z' })

    const r = await sweepSubscription(deps, contexto('2026-10-03'))

    expect(r.mudou).toBe(false)
    expect((await deps.subscriptions.findByCompany(EMPRESA))?.status).toBe('trial')
  })
})

describe('fim da tolerancia — RF-116, RF-117', () => {
  it('a loja vencida continua escrevendo durante a tolerancia', async () => {
    const deps = comAssinatura({ status: 'overdue', nextDueDate: '2026-10-05' })

    const r = await sweepSubscription(deps, contexto('2026-10-10'))

    /* Bloquear no vencimento seria nao ter tolerancia nenhuma. */
    expect([r.status, r.mudou]).toEqual(['overdue', false])
  })

  it('restringe no dia seguinte ao fim da tolerancia', async () => {
    const deps = comAssinatura({ status: 'overdue', nextDueDate: '2026-10-05' })

    const r = await sweepSubscription(deps, contexto('2026-10-11'))

    expect([r.status, r.mudou]).toEqual(['restricted', true])
  })
})

describe('a varredura e repetivel', () => {
  it('rodar de novo no mesmo dia nao muda nada', async () => {
    const deps = comAssinatura({ status: 'trial', trialEndsAt: '2026-10-03T23:59:59.999Z' })

    const primeira = await sweepSubscription(deps, contexto('2026-10-04'))
    const segunda = await sweepSubscription(deps, contexto('2026-10-04'))

    /* Varredura que nao suporta repeticao e varredura que ninguem pode
       reexecutar depois de uma falha no meio do laco. */
    expect([primeira.mudou, segunda.mudou]).toEqual([true, false])
  })

  it('nao mexe em ativa, restrita nem encerrada', async () => {
    for (const status of ['active', 'restricted', 'cancelled'] as const) {
      const deps = comAssinatura({ status, nextDueDate: '2026-01-01' })
      const r = await sweepSubscription(deps, contexto('2027-01-01'))
      expect([status, r.mudou]).toEqual([status, false])
    }
  })

  it('empresa sem assinatura nao e erro', async () => {
    const deps = { subscriptions: new InMemorySubscriptionRepository(), politica: POLITICA }

    const r = await sweepSubscription(deps, contexto('2026-10-04'))

    /* E o caso de todas as empresas anteriores a assinatura existir; uma
       excecao aqui derrubaria a varredura inteira na primeira delas. */
    expect([r.status, r.mudou]).toEqual([null, false])
  })
})

describe('o aviso sai por e-mail, uma vez — RF-111, RF-116', () => {
  type Mensagem = { to: string; subject: string; text: string }

  function comAviso(
    over: Partial<Subscription>,
    opcoes: { donos?: { nome: string; email: string }[]; falha?: (to: string) => boolean } = {},
  ) {
    const enviados: Mensagem[] = []
    const registrados = new Set<string>()
    const base = comAssinatura(over)
    return {
      enviados,
      registrados,
      deps: {
        ...base,
        avisar: {
          webUrl: 'https://eibuddy.com.br',
          email: {
            send: async (m: Mensagem) => {
              if (opcoes.falha?.(m.to) === true) throw new Error('535 senha recusada')
              enviados.push(m)
            },
          },
          notices: {
            jaAvisou: async (c: { kind: string; reference: string }) =>
              registrados.has(`${c.kind}:${c.reference}`),
            registrar: async (c: { kind: string; reference: string }) =>
              void registrados.add(`${c.kind}:${c.reference}`),
            destinatarios: async () => ({
              loja: 'Mercearia da Marta',
              donos: opcoes.donos ?? [{ nome: 'Marta Souza', email: 'marta@loja.local' }],
            }),
          },
        },
      },
    }
  }

  const TESTE = { status: 'trial', trialEndsAt: '2026-10-03T23:59:59.999Z' } as const

  it('fim do teste: manda uma vez, com o dia certo e o link da tela', async () => {
    const { deps, enviados } = comAviso(TESTE)

    const primeira = await sweepSubscription(deps, contexto('2026-10-01'))
    const segunda = await sweepSubscription(deps, contexto('2026-10-02'))

    expect([primeira.envio, segunda.envio]).toEqual(['enviado', 'ja-avisada'])
    expect(enviados).toHaveLength(1)
    expect(enviados[0]?.subject).toContain('Mercearia da Marta')
    expect(enviados[0]?.text).toContain('Olá, Marta!')
    expect(enviados[0]?.text).toContain('03/10/2026')
    expect(enviados[0]?.text).toContain('https://eibuddy.com.br/app/assinatura')
  })

  it('cedo demais nao manda nada', async () => {
    const { deps, enviados } = comAviso(TESTE)
    const r = await sweepSubscription(deps, contexto('2026-09-29'))
    expect([r.aviso, r.envio, enviados.length]).toEqual([null, null, 0])
  })

  it('no dia do bloqueio diz "restrito", e nao "vai acabar"', async () => {
    const { deps, enviados } = comAviso(TESTE)
    const r = await sweepSubscription(deps, contexto('2026-10-04'))
    expect([r.status, r.aviso?.kind]).toEqual(['restricted', 'restricted'])
    expect(enviados[0]?.subject).toMatch(/restrito/u)
  })

  it('cada fase do atraso avisa uma vez, e o bloqueio chega avisado', async () => {
    const { deps, enviados, registrados } = comAviso({
      status: 'overdue',
      nextDueDate: '2026-10-05',
    })
    const politica = { ...POLITICA, diasDeAvisoDoBloqueio: 3 }
    for (let d = 6; d <= 15; d += 1) {
      await sweepSubscription(
        { ...deps, politica },
        contexto(`2026-10-${String(d).padStart(2, '0')}`),
      )
    }
    expect([...registrados]).toEqual([
      'overdue:2026-10-05',
      'block_soon:2026-10-05',
      'restricted:2026-10-05',
    ])
    expect(enviados).toHaveLength(3)
  })

  it('e-mail que falha nao impede o estado, nao registra, e amanha tenta de novo', async () => {
    let quebrado = true
    const { deps, enviados, registrados } = comAviso(TESTE, { falha: () => quebrado })

    const r = await sweepSubscription(deps, contexto('2026-10-04'))
    expect([r.status, r.envio, r.motivoDaFalha]).toEqual([
      'restricted',
      'falhou',
      '535 senha recusada',
    ])
    expect(registrados.size).toBe(0)

    quebrado = false
    expect((await sweepSubscription(deps, contexto('2026-10-05'))).envio).toBe('enviado')
    expect(enviados).toHaveLength(1)
  })

  it('um socio com e-mail quebrado nao faz o outro receber todo dia', async () => {
    const { deps, enviados } = comAviso(TESTE, {
      donos: [
        { nome: 'Marta', email: 'marta@loja.local' },
        { nome: 'Rui', email: 'quebrado@loja.local' },
      ],
      falha: (to) => to.startsWith('quebrado'),
    })
    await sweepSubscription(deps, contexto('2026-10-01'))
    await sweepSubscription(deps, contexto('2026-10-02'))
    expect(enviados.map((m) => m.to)).toEqual(['marta@loja.local'])
  })

  it('loja sem dono ativo nao e erro', async () => {
    const { deps } = comAviso(TESTE, { donos: [] })
    expect((await sweepSubscription(deps, contexto('2026-10-01'))).envio).toBe('sem-dono')
  })
})

describe('conferir com o provedor antes de bloquear — NR-262', () => {
  const fatura = (dueDate: string, status: 'pending' | 'overdue'): ProviderInvoice => ({
    invoiceId: 'pay_1',
    amountCents: 8900,
    dueDate,
    status,
    pix: null,
  })

  async function varrer(
    over: Partial<Subscription>,
    hoje: string,
    openInvoice: () => Promise<ProviderInvoice | null>,
  ) {
    const deps = comAssinatura(over)
    await deps.subscriptions.linkToProvider({
      companyId: EMPRESA,
      planCode: 'completo',
      providerSubscriptionId: 'sub_1',
      providerStatus: 'ACTIVE',
      nextDueDate: over.nextDueDate ?? '2026-10-05',
      couponId: null,
      updatedAt: new Date(),
    })
    const r = await sweepSubscription(
      {
        ...deps,
        provider: {
          openInvoice,
          cancelSubscription: async () => undefined,
          settledInvoices: async () => [],
        },
      },
      contexto(hoje),
    )
    const g = await deps.subscriptions.findByCompany(EMPRESA)
    return { r, gravada: [g?.status, g?.nextDueDate, g?.restrictedAt === null] }
  }

  it('pagou e o aviso se perdeu: volta a ativa em vez de ser bloqueada', async () => {
    const { r, gravada } = await varrer(
      { status: 'overdue', nextDueDate: '2026-10-05' },
      '2026-10-11',
      async () => fatura('2026-11-05', 'pending'),
    )
    expect(gravada).toEqual(['active', '2026-11-05', true])
    expect(r.mudou).toBe(true)
  })

  it('bloqueada que quitou volta sozinha — RF-118', async () => {
    const { gravada } = await varrer(
      { status: 'restricted', nextDueDate: '2026-10-05', restrictedAt: '2026-10-11T10:00:00.000Z' },
      '2026-10-20',
      async () => null,
    )
    expect(gravada).toEqual(['active', '2026-11-05', true])
  })

  it('pagou a primeira antes do fim do teste, sem aviso: nao vira atrasada', async () => {
    const { gravada } = await varrer(
      { status: 'trial', trialEndsAt: '2026-10-05T23:59:59.999Z', nextDueDate: '2026-10-05' },
      '2026-10-06',
      async () => null,
    )
    expect(gravada).toEqual(['active', '2026-11-05', true])
  })

  it('ativa com fatura vencida no provedor passa a dever, desde aquela data', async () => {
    const { gravada } = await varrer(
      { status: 'active', nextDueDate: '2026-11-05' },
      '2026-11-07',
      async () => fatura('2026-11-05', 'overdue'),
    )
    expect(gravada).toEqual(['overdue', '2026-11-05', true])
  })

  it('deve duas e a mais antiga ja passou da tolerancia: bloqueia', async () => {
    const { gravada } = await varrer(
      { status: 'active', nextDueDate: '2026-12-05' },
      '2026-11-20',
      async () => fatura('2026-11-05', 'overdue'),
    )
    expect(gravada).toEqual(['restricted', '2026-11-05', false])
  })

  it('em dia e sem fatura nova gerada: nada muda', async () => {
    const { r, gravada } = await varrer(
      { status: 'active', nextDueDate: '2026-11-05' },
      '2026-10-20',
      async () => null,
    )
    expect([r.mudou, ...gravada]).toEqual([false, 'active', '2026-11-05', true])
  })

  it('provedor fora do ar: LANCA, e ninguem e bloqueado na duvida', async () => {
    const deps = comAssinatura({ status: 'overdue', nextDueDate: '2026-10-05' })
    await deps.subscriptions.linkToProvider({
      companyId: EMPRESA,
      planCode: 'completo',
      providerSubscriptionId: 'sub_1',
      providerStatus: 'ACTIVE',
      nextDueDate: '2026-10-05',
      couponId: null,
      updatedAt: new Date(),
    })
    const provider = {
      openInvoice: async () => {
        throw new Error('Asaas fora do ar')
      },
      cancelSubscription: async () => undefined,
      settledInvoices: async () => [],
    }
    await expect(sweepSubscription({ ...deps, provider }, contexto('2026-10-30'))).rejects.toThrow(
      /fora do ar/u,
    )
    expect((await deps.subscriptions.findByCompany(EMPRESA))?.status).toBe('overdue')
  })
})

/* NR-279: e desta gravacao que nasce a comissao de quem indicou a loja. */
describe('as mensalidades pagas, copiadas do provedor', () => {
  const paga = (refunded = false): SettledInvoice => ({
    invoiceId: 'pay_1',
    amountCents: 6230,
    dueDate: '2026-10-05',
    paidOn: '2026-10-04',
    refunded,
  })

  async function comVinculo(over: Partial<Subscription>) {
    const deps = comAssinatura(over)
    await deps.subscriptions.linkToProvider({
      companyId: EMPRESA,
      planCode: 'completo',
      providerSubscriptionId: 'sub_1',
      providerStatus: 'ACTIVE',
      nextDueDate: over.nextDueDate ?? '2026-11-05',
      couponId: null,
      updatedAt: new Date(),
    })
    return deps
  }

  it('grava a paga, e o estorno depois', async () => {
    const deps = await comVinculo({ status: 'active' })
    let lista = [paga()]
    const provider = {
      openInvoice: async () => null,
      cancelSubscription: async () => undefined,
      settledInvoices: async () => lista,
    }

    await sweepSubscription({ ...deps, provider }, contexto('2026-10-10'))
    expect(deps.subscriptions.pagas.get(EMPRESA)?.get('pay_1')).toEqual(paga())

    lista = [paga(true)]
    await sweepSubscription({ ...deps, provider }, contexto('2026-10-11'))
    expect(deps.subscriptions.pagas.get(EMPRESA)?.get('pay_1')?.refunded).toBe(true)
  })

  it('loja sem recorrencia no provedor nao pergunta nada', async () => {
    const deps = comAssinatura({ status: 'trial', trialEndsAt: '2026-10-30T23:59:59.999Z' })
    let perguntou = false
    const provider = {
      openInvoice: async () => null,
      cancelSubscription: async () => undefined,
      settledInvoices: async () => {
        perguntou = true
        return []
      },
    }
    await sweepSubscription({ ...deps, provider }, contexto('2026-10-10'))
    expect(perguntou).toBe(false)
  })

  it('a lista que nao veio LANCA, mas so depois de o estado estar gravado', async () => {
    const deps = await comVinculo({ status: 'active', nextDueDate: '2026-10-05' })
    const provider = {
      openInvoice: async () => ({
        invoiceId: 'pay_1',
        amountCents: 8900,
        dueDate: '2026-10-05',
        status: 'overdue' as const,
        pix: null,
      }),
      cancelSubscription: async () => undefined,
      settledInvoices: async () => {
        throw new Error('Asaas fora do ar')
      },
    }
    await expect(sweepSubscription({ ...deps, provider }, contexto('2026-10-07'))).rejects.toThrow(
      /fora do ar/u,
    )
    expect((await deps.subscriptions.findByCompany(EMPRESA))?.status).toBe('overdue')
  })
})
