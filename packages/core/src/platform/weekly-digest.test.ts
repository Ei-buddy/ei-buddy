import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CompanyMetricFacts } from '../ports/platform-metrics.js'
import type { WeekIncidents, WeekResponseTimes, WeeklyDigestLog } from '../ports/weekly-digest.js'
import { isDigestOverdue, previousWeek } from './digest-week.js'
import { aiTurns, company, noon, product, sale } from './metrics-fixtures.js'
import {
  composeWeeklyDigest,
  sendWeeklyDigest,
  type SendWeeklyDigestDeps,
  type WeeklyDigestContentDeps,
} from './weekly-digest.js'

/** O resumo de segunda-feira, das fontes ate o texto que o time le — FR-012, FR-013, NR-406. */

const TZ = 'America/Sao_Paulo'
/** Segunda-feira, 21/12/2026, as 8h de Brasilia. */
const MONDAY_8AM = new Date('2026-12-21T11:00:00.000Z')
const FULL_WEEK_HOURS = 168

const uuid = (n: number): string => `3f0c1c52-5d0f-4c1e-9a55-${String(n).padStart(12, '0')}`

const store = (id: string, name: string, createdOn: string, over: Partial<CompanyMetricFacts>) =>
  company(name, createdOn, { companyId: id, ...over })

const noIncidents: WeekIncidents = {
  status: 'ok',
  newErrors: 0,
  discardedJobs: [],
  watchedHours: FULL_WEEK_HOURS,
}
const allWithin: WeekResponseTimes = {
  status: 'ok',
  measuredHours: 90,
  times: [
    { kind: 'route', name: 'POST /sales', count: 340, p95Ms: 1_500, target: { p95Ms: 1_500 } },
    { kind: 'provider', name: 'openai', count: 50, p95Ms: 20_000 },
  ],
}

function content(over: {
  incidents?: WeeklyDigestContentDeps['sources']['incidents']
  responseTimes?: WeeklyDigestContentDeps['sources']['responseTimes']
  companies?: readonly CompanyMetricFacts[]
  usage?: WeeklyDigestContentDeps['usage']
  sentry?: string
}) {
  const failures: string[] = []
  const companies = over.companies ?? []
  const deps: WeeklyDigestContentDeps = {
    timeZone: TZ,
    sources: {
      incidents: over.incidents ?? (async () => noIncidents),
      responseTimes: over.responseTimes ?? (async () => allWithin),
    },
    usage:
      'usage' in over
        ? over.usage
        : {
            listCompanyIds: async () => companies.map((c) => c.companyId),
            companyMetrics: {
              factsOf: async (id) => companies.find((c) => c.companyId === id),
            },
          },
    origin: {
      environment: 'produção',
      links: {
        metrics: 'https://eibuddy.example.com/app/plataforma/metricas',
        queues: 'https://eibuddy.example.com/app/plataforma/filas',
        ...(over.sentry === undefined ? {} : { newErrors: over.sentry }),
      },
    },
    onSourceFailure: (source) => failures.push(source),
    sourceTimeoutMs: 50,
  }
  return { deps, failures }
}

const textOf = async (over: Parameters<typeof content>[0]) =>
  (await composeWeeklyDigest(content(over).deps, MONDAY_8AM)).text

describe('a semana do resumo', () => {
  const instants = (now: string) => {
    const { monday, sunday, interval } = previousWeek(new Date(now), TZ)
    return [monday, sunday, interval.from.toISOString(), interval.to.toISOString()]
  }

  it('segunda as 8h: de segunda 0h ate a virada do domingo, em Brasilia', () => {
    expect(instants('2026-12-21T11:00:00.000Z')).toEqual([
      '2026-12-14',
      '2026-12-20',
      '2026-12-14T03:00:00.000Z',
      '2026-12-21T03:00:00.000Z',
    ])
  })

  it.each([
    ['virada de mes', '2026-11-02T11:00:00.000Z', ['2026-10-26', '2026-11-01']],
    ['virada de ano', '2027-01-04T11:00:00.000Z', ['2026-12-28', '2027-01-03']],
    ['fevereiro bissexto', '2028-03-06T11:00:00.000Z', ['2028-02-28', '2028-03-05']],
  ])('%s', (_name, now, days) => {
    expect(instants(now).slice(0, 2)).toEqual(days)
  })

  it('o dia e o de Brasilia: domingo as 23h ainda e a semana em curso', () => {
    /* Em UTC ja e segunda-feira. */
    expect(instants('2026-12-21T02:00:00.000Z').slice(0, 2)).toEqual(['2026-12-07', '2026-12-13'])
    expect(instants('2026-12-21T03:00:00.000Z').slice(0, 2)).toEqual(['2026-12-14', '2026-12-20'])
  })

  it('com horario de verao a semana comeca na meia-noite do relogio de la', () => {
    /* Nova York: o relogio atrasou no domingo, 1/11/2026, e a semana teve 169 horas. */
    const { interval } = previousWeek(new Date('2026-11-02T15:00:00.000Z'), 'America/New_York')
    expect(interval.from.toISOString()).toBe('2026-10-26T04:00:00.000Z')
    expect(interval.to.toISOString()).toBe('2026-11-02T05:00:00.000Z')
  })

  it.each([
    ['segunda, 7h59', '2026-12-21T10:59:59.000Z', false],
    ['segunda, 8h', '2026-12-21T11:00:00.000Z', true],
    ['segunda, 23h59', '2026-12-22T02:59:00.000Z', true],
    ['terca, 0h', '2026-12-22T03:00:00.000Z', false],
    ['domingo, 12h', '2026-12-20T15:00:00.000Z', false],
  ])('atrasado? %s', (_name, now, expected) => {
    expect(isDigestOverdue(new Date(now), TZ)).toBe(expected)
  })

  describe('em qualquer fuso da maquina', () => {
    const original = process.env.TZ
    afterEach(() => {
      if (original === undefined) delete process.env.TZ
      else process.env.TZ = original
    })

    it.each([
      ['UTC', 0],
      ['Asia/Tokyo', -540],
      ['America/Los_Angeles', 480],
    ])('%s', (machine, offsetMinutes) => {
      process.env.TZ = machine
      expect(new Date('2027-01-04T11:00:00.000Z').getTimezoneOffset()).toBe(offsetMinutes)
      expect(instants('2027-01-04T11:00:00.000Z')).toEqual([
        '2026-12-28',
        '2027-01-03',
        '2026-12-28T03:00:00.000Z',
        '2027-01-04T03:00:00.000Z',
      ])
      expect(isDigestOverdue(new Date('2027-01-04T10:59:00.000Z'), TZ)).toBe(false)
      expect(isDigestOverdue(new Date('2027-01-04T11:00:00.000Z'), TZ)).toBe(true)
    })
  })
})

describe('o texto', () => {
  it('semana cheia: o que pede acao primeiro, com id, quantidade e link', async () => {
    const text = await textOf({
      sentry: 'https://eibuddy.sentry.io/issues/',
      incidents: async () => ({
        ...noIncidents,
        newErrors: 2,
        discardedJobs: [
          { queue: 'invoice-issue', count: 3 },
          { queue: 'low-stock-digest', count: 1 },
        ],
      }),
      responseTimes: async () => ({
        status: 'ok',
        measuredHours: 90,
        times: [
          { kind: 'buddy', name: 'answer', count: 212, p95Ms: 6_500, target: { p95Ms: 5_000 } },
          { kind: 'route', name: 'GET /clientes', count: 7, p95Ms: 2_000, target: { p95Ms: 400 } },
          {
            kind: 'route',
            name: 'GET /produtos',
            count: 45,
            p95Ms: Infinity,
            target: { p95Ms: 400 },
          },
          {
            kind: 'route',
            name: 'POST /sales',
            count: 340,
            p95Ms: 2_000,
            target: { p95Ms: 1_500 },
          },
        ],
      }),
      companies: [
        store(uuid(1), 'Padaria da Maria', '2026-12-08', {
          dataCompletedAt: noon('2026-12-09'),
          aiTurns: [aiTurns({ turns: 200, costUsdMicros: 8_400_000 })],
        }),
        store(uuid(2), 'Mercado do Joao', '2026-12-10', {
          products: [product('2026-12-12')],
          aiTurns: [aiTurns({ turns: 12, costUsdMicros: 1_250_000, unpricedTurns: 4 })],
        }),
      ],
    })

    expect(text).toMatchInlineSnapshot(`
      "**Resumo da semana** (produção)
      De 14/12/2026 a 20/12/2026

      __Pede ação__

      **4 jobs descartados**: não vão tentar de novo sozinhos
      - NFC-e: emissão (3)
      - Estoque baixo (1)
      Filas: <https://eibuddy.example.com/app/plataforma/filas>

      **2 erros novos** na semana
      Sentry: <https://eibuddy.sentry.io/issues/>

      **3 tempos acima da meta** (95% das respostas)
      - \`POST /sales\`: até 2 s, meta 1,5 s (340 respostas)
      - Buddy, resposta: até 6,5 s, meta 5 s (212 respostas)
      - \`GET /produtos\`: mais de 1 minuto, meta 400 ms (45 respostas)

      **2 lojas paradas** há 3 dias ou mais
      - \`3f0c1c52-5d0f-4c1e-9a55-000000000001\`: falta o primeiro produto, há 12 dias
      - \`3f0c1c52-5d0f-4c1e-9a55-000000000002\`: falta a primeira venda, há 9 dias

      __Para saber__
      - Acima da meta com menos de 20 respostas, pouco para concluir: 1

      **Custo de IA**: pelo menos US$ 9,65 em 212 respostas. O total é maior: 4 sem preço cadastrado
      - \`3f0c1c52-5d0f-4c1e-9a55-000000000001\`: US$ 8,40
      - \`3f0c1c52-5d0f-4c1e-9a55-000000000002\`: US$ 1,25

      Métricas: <https://eibuddy.example.com/app/plataforma/metricas>"
    `)
  })

  it('semana sem incidente: sai do mesmo jeito, e diz que nao houve nada', async () => {
    const text = await textOf({
      companies: [
        store(uuid(1), 'Padaria da Maria', '2026-12-01', {
          products: [product('2026-12-02')],
          sales: [sale('2026-12-03'), sale('2026-12-14')],
          aiTurns: [aiTurns({ turns: 210, costUsdMicros: 3_100_000 })],
        }),
      ],
    })

    expect(text).toMatchInlineSnapshot(`
      "**Resumo da semana** (produção)
      De 14/12/2026 a 20/12/2026

      **Nada pede ação.**

      __Para saber__
      - Jobs descartados: nenhum
      - Erros novos: nenhum
      - Tempo acima da meta: nenhum
      - Lojas paradas há 3 dias ou mais: nenhuma

      **Custo de IA**: US$ 3,10 em 210 respostas
      - \`3f0c1c52-5d0f-4c1e-9a55-000000000001\`: US$ 3,10

      Métricas: <https://eibuddy.example.com/app/plataforma/metricas>"
    `)
  })

  it('cada fonte fora do ar aparece como "sem dado", e as outras saem', async () => {
    const down = async (): Promise<never> => {
      throw new Error('ECONNREFUSED')
    }
    const { deps, failures } = content({
      incidents: down,
      usage: { listCompanyIds: down, companyMetrics: { factsOf: down } },
    })
    const { text } = await composeWeeklyDigest(deps, MONDAY_8AM)

    expect(text).toMatchInlineSnapshot(`
      "**Resumo da semana** (produção)
      De 14/12/2026 a 20/12/2026

      **Nada pede ação no que deu para conferir.** Falta o que está em "Sem dado".

      __Sem dado__ (não quer dizer zero)
      - Jobs descartados e erros novos: a fonte não respondeu
      - Lojas paradas e custo de IA: a fonte não respondeu

      __Para saber__
      - Tempo acima da meta: nenhum

      Métricas: <https://eibuddy.example.com/app/plataforma/metricas>"
    `)
    expect(failures.sort()).toEqual(['incidents', 'usage'])
  })

  it('todas fora do ar: ainda sai, e nada vira zero', async () => {
    const text = await textOf({
      incidents: async () => ({ status: 'no_data', reason: 'empty' }),
      /* Pendurada: aceita e nunca responde. */
      responseTimes: () => new Promise<never>(() => undefined),
      usage: undefined,
    })
    expect(text).toContain('- Jobs descartados e erros novos: nada foi medido nessa semana')
    expect(text).toContain('- Tempo de resposta: a fonte não respondeu')
    expect(text).toContain('- Lojas paradas e custo de IA: a fonte não respondeu')
    expect(text).not.toMatch(/nenhum|US\$|\b0\b/)
  })

  it('contagem de parte da semana nao passa por semana inteira', async () => {
    const text = await textOf({ incidents: async () => ({ ...noIncidents, watchedHours: 40 }) })
    expect(text).toContain('contados só em 40 das 168 horas da semana')
    expect(text).toContain('**Nada pede ação no que deu para conferir.**')
  })

  it('rota pouco usada acima da meta nao pede acao, mas e contada', async () => {
    const text = await textOf({
      responseTimes: async () => ({
        status: 'ok',
        measuredHours: 5,
        times: [{ kind: 'route', name: 'GET /x', count: 19, p95Ms: 500, target: { p95Ms: 400 } }],
      }),
    })
    expect(text).toContain('- Tempo acima da meta: nenhum')
    expect(text).toContain('- Acima da meta com menos de 20 respostas, pouco para concluir: 1')
    expect(text).toContain('- Tempo de resposta: houve medida só em 5 horas')
  })

  it.each([
    [{ turns: 0 }, 'nenhuma resposta do Buddy na semana'],
    [{ turns: 3, unpricedTurns: 3 }, 'sem preço cadastrado para 3 respostas'],
    [{ turns: 1, costUsdMicros: 900 }, 'menos de US$ 0,01 em 1 resposta'],
    [
      { turns: 1_200, costUsdMicros: 1_234_560_000, unpricedTurns: 2 },
      'pelo menos US$ 1.234,56 em 1.200 respostas. O total é maior: 2 sem preço cadastrado',
    ],
  ])('custo de IA: %o', async (turns, expected) => {
    const companies = [store(uuid(1), 'Loja', '2026-12-01', { aiTurns: [aiTurns(turns)] })]
    expect(await textOf({ companies })).toContain(`**Custo de IA**: ${expected}`)
  })

  it('a pior semana cabe no Discord e nao leva nome de loja', async () => {
    const companies = Array.from({ length: 80 }, (_, n) =>
      store(uuid(n), `Padaria da Maria ${n}`, '2026-10-01', {
        aiTurns: [aiTurns({ turns: 9_999, costUsdMicros: 98_765_432, unpricedTurns: 1 })],
      }),
    )
    const text = await textOf({
      companies,
      incidents: async () => ({
        status: 'ok',
        newErrors: 1_234,
        watchedHours: 3,
        discardedJobs: Array.from({ length: 12 }, (_, n) => ({
          queue: `fila-de-nome-comprido-${n}`,
          count: 10_000 - n,
        })),
      }),
      responseTimes: async () => ({
        status: 'ok',
        measuredHours: 2,
        times: Array.from({ length: 40 }, (_, n) => ({
          kind: 'route',
          name: `POST /webhooks/focus/nfsen/:companyId/um-caminho-bem-comprido/${n}`,
          count: 5_000,
          p95Ms: 30_000,
          target: { p95Ms: 800 },
        })),
      }),
    })
    expect(text.length).toBeLessThanOrEqual(2_000)
    expect(text).toContain('**80 lojas paradas**')
    expect(text).toMatch(/- e mais \d+/)
    expect(text).toContain('Métricas: <https://')
    expect(text).not.toMatch(/padaria|maria/i)
  })
})

describe('o envio, uma vez por semana', () => {
  /** A memoria entre processos, com a reserva que expira. */
  function createLog(): WeeklyDigestLog & { expireReservation(): void } {
    const weeks = new Map<string, 'sending' | 'sent'>()
    return {
      wasSent: async (week) => weeks.get(week) === 'sent',
      reserve: async (week) => {
        const state = weeks.get(week)
        if (state === 'sent') return 'already_sent'
        if (state === 'sending') return 'in_progress'
        weeks.set(week, 'sending')
        return 'reserved'
      },
      confirm: async (week) => void weeks.set(week, 'sent'),
      release: async (week) => void weeks.delete(week),
      expireReservation: () => weeks.clear(),
    }
  }

  function setup() {
    const sent: string[] = []
    const digestLog = createLog()
    const send = vi.fn<SendWeeklyDigestDeps['channel']['send']>(async (text) => {
      sent.push(text)
      return { status: 'delivered' }
    })
    const deps: SendWeeklyDigestDeps = { ...content({}).deps, digestLog, channel: { send } }
    return { deps, sent, send, digestLog }
  }

  it('dois workers ao mesmo tempo, e outro depois: uma mensagem', async () => {
    const { deps, sent } = setup()
    const both = await Promise.allSettled([
      sendWeeklyDigest(deps, MONDAY_8AM),
      sendWeeklyDigest(deps, MONDAY_8AM),
    ])
    expect(both.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(await sendWeeklyDigest(deps, new Date('2026-12-23T11:00:00.000Z'))).toEqual({
      outcome: 'already_sent',
      week: '2026-12-14',
    })
    expect(sent).toHaveLength(1)
  })

  it('na semana seguinte sai outra', async () => {
    const { deps, sent } = setup()
    await sendWeeklyDigest(deps, MONDAY_8AM)
    await sendWeeklyDigest(deps, new Date('2026-12-28T11:00:00.000Z'))
    expect(sent.map((text) => text.split('\n')[1])).toEqual([
      'De 14/12/2026 a 20/12/2026',
      'De 21/12/2026 a 27/12/2026',
    ])
  })

  it('o envio que falhou nao fica como feito: a tentativa seguinte manda', async () => {
    const { deps, sent, send } = setup()
    send.mockResolvedValueOnce({ status: 'failed', reason: 'HTTP 500' })
    await expect(sendWeeklyDigest(deps, MONDAY_8AM)).rejects.toThrow(/HTTP 500/)
    expect(sent).toHaveLength(0)
    expect(await sendWeeklyDigest(deps, MONDAY_8AM)).toMatchObject({ outcome: 'sent' })
    expect(sent).toHaveLength(1)
  })

  it('quem morreu no meio do envio nao cala o resumo: a reserva expira', async () => {
    const { deps, sent, digestLog } = setup()
    await digestLog.reserve('2026-12-14')
    await expect(sendWeeklyDigest(deps, MONDAY_8AM)).rejects.toThrow(/em andamento/)
    digestLog.expireReservation()
    await sendWeeklyDigest(deps, MONDAY_8AM)
    expect(sent).toHaveLength(1)
  })
})
