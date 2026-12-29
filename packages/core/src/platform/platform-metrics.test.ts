import type { MetricId, PlatformMetric, PlatformMetricsQuery } from '@na-regua/contracts'
import { describe, expect, it } from 'vitest'
import type { CompanyMetricFacts, PlatformMetrics } from '../ports/platform-metrics.js'
import { aiTurns, company, noon, product, sale, subscription } from './metrics-fixtures.js'
import { markTestCompany, readPlatformMetrics } from './platform-metrics.js'

/**
 * M1 a M7 e o funil contra a conta feita a mao — NR-410, SC-005.
 *
 * Hoje e terca, 22/12/2026. As semanas fechadas que terminam em dezembro sao
 * 30/11 a 06/12, 07/12 a 13/12 e 14/12 a 20/12.
 */
const TODAY = noon('2026-12-22')
const RATE = 5_400_000 /* R$ 5,40 por dolar */

const padaria = company('Padaria', '2026-11-01', {
  dataCompletedAt: noon('2026-11-01'),
  products: [product('2026-11-01')],
  subscription: subscription('completo', ['2026-11-01', 'trial'], ['2026-11-15', 'active']),
  sales: [
    /* Dez minutos depois de criar a conta. */
    sale('2026-11-01', { firstAt: new Date('2026-11-01T15:10:00.000Z') }),
    /* 30o dia, as 23h30 de Brasilia: em UTC ja e dezembro. */
    sale('2026-11-30', { firstAt: new Date('2026-12-01T02:30:00.000Z') }),
    sale('2026-12-01', { count: 3 }),
    sale('2026-12-01', { count: 2, channel: 'whatsapp' }),
    sale('2026-12-08', { count: 4, channel: 'whatsapp' }),
    /* Hoje, na semana ainda aberta. */
    sale('2026-12-22'),
  ],
  aiTurns: [
    aiTurns({ outcome: 'answered', turns: 6, costUsdMicros: 30_000, durationMs: 6_000 }),
    aiTurns({ outcome: 'recorded', turns: 2, costUsdMicros: 10_000, durationMs: 4_000 }),
    aiTurns({ outcome: 'corrected' }),
    aiTurns({ outcome: 'failed' }),
    aiTurns({ turns: 5, costUsdMicros: 9_000, isByPlatformAdmin: true }),
  ],
})

const mercado = company('Mercado', '2026-11-10', {
  dataCompletedAt: noon('2026-11-10'),
  products: [product('2026-11-11')],
  subscription: subscription(
    'sem-nota',
    ['2026-11-10', 'trial'],
    ['2026-11-20', 'active'],
    ['2026-11-28', 'overdue'],
    ['2026-12-05', 'restricted'],
  ),
  sales: [
    /* Dois dias depois de criar a conta. */
    sale('2026-11-12'),
    /* 31o dia: um depois da janela da M1. */
    sale('2026-12-10', { count: 5 }),
    sale('2026-12-10', { count: 7, status: 'cancelled' }),
    sale('2026-12-10', { count: 1, status: 'returned' }),
    sale('2026-12-10', { count: 2, isByPlatformAdmin: true }),
  ],
  aiTurns: [
    aiTurns({ outcome: 'proposed', turns: 3, costUsdMicros: 10_000, unpricedTurns: 1 }),
    aiTurns({ outcome: 'declined' }),
  ],
})

/* Cadastro completo e sem produto ha 3 dias. O que existe foi o suporte que fez. */
const oficina = company('Oficina', '2026-12-19', {
  dataCompletedAt: noon('2026-12-19'),
  products: [product('2026-12-20', { isByPlatformAdmin: true })],
  sales: [sale('2026-12-20', { isByPlatformAdmin: true })],
})

const encerrada = company('Encerrada', '2026-10-01', {
  subscription: subscription('uma-nota', ['2026-10-01', 'active'], ['2026-12-02', 'cancelled']),
})

const lojaDoTime = company('Loja do time', '2026-11-01', {
  isTest: true,
  sales: [sale('2026-11-02'), sale('2026-12-01', { count: 100, channel: 'whatsapp' })],
  aiTurns: [aiTurns({ turns: 50, costUsdMicros: 1_000_000 })],
})

const everyone = [padaria, mercado, oficina, encerrada, lojaDoTime]

function deps(companies: readonly CompanyMetricFacts[], brlMicrosPerUsd?: number) {
  const marks: unknown[] = []
  const platformMetrics: PlatformMetrics = {
    readFacts: async () => companies,
    markTestCompany: async (...mark) => {
      marks.push(mark)
      return companies.some((c) => c.companyId === mark[1]) ? 'changed' : 'not_found'
    },
  }
  return {
    marks,
    platformAdmin: { isPlatformAdmin: async (id: string) => id === 'super' },
    platformMetrics,
    metricsSettings: { timeZone: 'America/Sao_Paulo', brlMicrosPerUsd },
  }
}

const read = (
  companies: readonly CompanyMetricFacts[],
  query: Partial<PlatformMetricsQuery> = {},
  now = TODAY,
  rate: number | undefined = RATE,
) => readPlatformMetrics(deps(companies, rate), 'super', { stores: 'real', ...query }, now)

async function metric(id: MetricId, ...args: Parameters<typeof read>): Promise<PlatformMetric> {
  const found = (await read(...args)).metrics.find((m) => m.id === id)
  if (found === undefined) throw new Error(`${id} nao veio`)
  return found
}

/** So o que se confere a mao: o valor e o que foi contado. */
async function counted(id: MetricId, ...args: Parameters<typeof read>) {
  const m = await metric(id, ...args)
  return m.status === 'ok'
    ? { value: m.value, of: [m.numerator, m.denominator] }
    : { reason: m.reason, of: [m.numerator, m.denominator] }
}

describe('as sete metricas batem com a conta a mao', () => {
  it('M1: das tres com 30 dias, so a Padaria vendeu entre o 24o e o 30o', async () => {
    /* Padaria (24 a 30/11): vendeu dia 30. Mercado (03 a 09/12): so vendeu dia 10.
       Encerrada: nunca vendeu, e continua na conta. Oficina: 4 dias de conta. */
    expect(await counted('M1', everyone)).toEqual({ value: 1 / 3, of: [1, 3] })
  })

  it('M2: 6 das 15 vendas de dezembro vieram do WhatsApp', async () => {
    /* Padaria 3 + 2 + 4 + 1 = 10, com 6 do WhatsApp; Mercado 5. */
    expect(await counted('M2', everyone)).toEqual({ value: 6 / 15, of: [6, 15] })
  })

  it('M3: a mediana entre 10 minutos e 2 dias, em 2 de 4 lojas', async () => {
    /* (600 + 172.800) / 2 segundos. */
    expect(await counted('M3', everyone)).toEqual({ value: 86_700, of: [2, 4] })
  })

  it('M4: 15 vendas em 3 semanas de loja ativa', async () => {
    /* 1a semana: Padaria 1 + 3 + 2 = 6. 2a: Padaria 4, Mercado 5. 3a: ninguem. */
    expect(await counted('M4', everyone)).toEqual({ value: 5, of: [15, 3] })
  })

  it('M5: 12 de 14 mensagens sem falha nem correcao', async () => {
    /* Padaria 6 + 2 de 10; Mercado 3 + 1 de 4. As 5 do suporte nao entram. */
    expect(await counted('M5', everyone)).toEqual({ value: 12 / 14, of: [12, 14] })
  })

  it('M6: das 3 pagantes em 1o de dezembro, 2 sairam', async () => {
    /* Mercado bloqueado em 05/12 e Encerrada cancelada em 02/12. */
    expect(await counted('M6', everyone)).toEqual({ value: 2 / 3, of: [2, 3] })
  })

  it('M7: R$ 0,27 de IA sobre R$ 237,00 de mensalidade', async () => {
    /* US$ 0,05 (40 + 10 mil micros) x 5,40. Mensalidades: 89 + 69 + 79. */
    expect(await counted('M7', everyone)).toEqual({
      value: 270_000 / 237_000_000,
      of: [270_000, 237_000_000],
    })
  })

  it('cada numero leva a definicao, e vem na ordem de M1 a M7', async () => {
    const { metrics } = await read(everyone)
    expect(metrics.map((m) => m.id)).toEqual(['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7'])
    expect(metrics.every((m) => m.definition.length > 20)).toBe(true)
  })
})

describe('sem dado suficiente, ausencia e nao zero', () => {
  it('sem loja nenhuma, as sete ficam sem dado', async () => {
    const { metrics } = await read([])
    expect(metrics.map((m) => m.status === 'no_data' && m.reason)).toEqual([
      'no_store_old_enough',
      'no_sales',
      'no_first_sale',
      'no_sales',
      'no_turns',
      'no_active_subscriptions',
      'no_subscription_fee',
    ])
  })

  it('M7 sem cotacao e ausente, e nunca convertida por um valor inventado', async () => {
    const semCotacao = readPlatformMetrics(deps(everyone), 'super', { stores: 'real' }, TODAY)
    const m7 = (await semCotacao).metrics.at(-1)
    expect(m7).toMatchObject({ id: 'M7', status: 'no_data', reason: 'no_exchange_rate' })
    expect(m7?.numerator).toBeNull()
  })

  it('M7 com todos os turnos sem preco e ausente, e o custo nao vira zero', async () => {
    const semPreco = { ...padaria, aiTurns: [aiTurns({ turns: 4, unpricedTurns: 4 })] }
    expect(await counted('M7', [semPreco])).toEqual({
      reason: 'no_priced_turns',
      of: [null, 89_000_000],
    })
    const { aiUsage } = await read([semPreco])
    expect(aiUsage.total).toMatchObject({ turns: 4, unpricedTurns: 4, costUsdMicros: null })
  })

  it('M4 fica sem dado enquanto nenhuma semana do mes fechou', async () => {
    expect(await counted('M4', everyone, {}, noon('2026-12-06'))).toEqual({
      reason: 'no_complete_week',
      of: [0, 0],
    })
    /* Na segunda, a primeira semana ja conta. */
    expect(await counted('M4', everyone, {}, noon('2026-12-07'))).toEqual({
      value: 6,
      of: [6, 1],
    })
  })

  it('M1 zero de verdade continua zero: a loja existe ha 30 dias e nao vendeu', async () => {
    expect(await counted('M1', [encerrada])).toEqual({ value: 0, of: [0, 1] })
  })
})

describe('casos que a spec deixa abertos', () => {
  it('a M1 so inclui a loja quando o 30o dia terminou', async () => {
    /* Criada em 01/11: o 30o dia e 30/11, entao entra em 01/12. */
    expect(await counted('M1', [padaria], {}, new Date('2026-12-01T02:59:59.000Z'))).toMatchObject({
      reason: 'no_store_old_enough',
    })
    expect(await counted('M1', [padaria], {}, new Date('2026-12-01T03:00:00.000Z'))).toMatchObject({
      of: [1, 1],
    })
  })

  it.each([
    ['23o dia', '2026-11-23', 0],
    ['24o dia', '2026-11-24', 1],
    ['30o dia', '2026-11-30', 1],
    ['31o dia', '2026-12-01', 0],
  ])('a janela da M1: venda no %s', async (_, day, retained) => {
    const loja = company('Janela', '2026-11-01', { sales: [sale(day)] })
    expect(await counted('M1', [loja])).toMatchObject({ of: [retained, 1] })
  })

  it('o dia da conta e o do fuso da loja: criada as 23h de 31/10 em Brasilia', async () => {
    /* Em UTC seria 01/11, e a janela comecaria um dia depois. */
    const loja = company('Virada', '2026-10-31', {
      createdAt: new Date('2026-11-01T02:00:00.000Z'),
      sales: [sale('2026-11-23')],
    })
    expect(await counted('M1', [loja])).toMatchObject({ of: [1, 1] })
  })

  it('a virada do mes na M2 segue o dia da loja, e nao o do servidor', async () => {
    /* A venda de 30/11 as 23h30 e de novembro, embora em UTC seja de dezembro. */
    const loja = { ...padaria, sales: padaria.sales.filter((s) => s.day === '2026-11-30') }
    expect(await counted('M2', [loja], { month: '2026-12' })).toMatchObject({ reason: 'no_sales' })
    expect(await counted('M2', [loja], { month: '2026-11' })).toMatchObject({ of: [0, 1] })
  })

  it('a semana que atravessa a virada pertence ao mes do domingo, e so a ele', async () => {
    /* 30/11 a 06/12 e de dezembro. As de novembro: 26/10 a 01/11, ..., 23 a 29/11. */
    const loja = company('Semanas', '2026-10-01', {
      sales: [sale('2026-10-26', { count: 2 }), sale('2026-11-30', { count: 8 })],
    })
    expect(await counted('M4', [loja], { month: '2026-11' })).toEqual({ value: 2, of: [2, 1] })
    expect(await counted('M4', [loja], { month: '2026-12' })).toEqual({ value: 8, of: [8, 1] })
  })

  it('venda com data anterior a conta nao conta em lugar nenhum', async () => {
    const importada = company('Importada', '2026-11-01', {
      sales: [sale('2026-10-20', { isBeforeAccount: true, count: 40 })],
    })
    expect(await counted('M3', [importada])).toMatchObject({ reason: 'no_first_sale', of: [0, 1] })
    expect(await counted('M2', [importada], { month: '2026-10' })).toMatchObject({
      reason: 'no_sales',
    })
  })

  it('cancelar a primeira venda passa a M3 para a seguinte', async () => {
    const loja = company('Errou', '2026-12-01', {
      sales: [sale('2026-12-01', { status: 'cancelled' }), sale('2026-12-03')],
    })
    expect(await counted('M3', [loja])).toMatchObject({ value: 2 * 86_400 })
  })

  it('no mes ja fechado, o que veio depois nao entra', async () => {
    /* Em novembro a Padaria ja tinha 30 dias, e o Mercado e a Oficina nao. */
    expect(await counted('M1', everyone, { month: '2026-11' })).toMatchObject({ of: [1, 2] })
    /* A Oficina so nasceu em dezembro. */
    expect(await counted('M3', everyone, { month: '2026-11' })).toMatchObject({ of: [2, 3] })
    const { period } = await read(everyone, { month: '2026-11' })
    expect(period).toEqual({
      month: '2026-11',
      from: '2026-11-01',
      to: '2026-11-30',
      isPartial: false,
    })
  })

  it('o mes corrente avisa que e parcial, e mes futuro e recusado', async () => {
    expect((await read(everyone)).period).toMatchObject({ to: '2026-12-22', isPartial: true })
    /* 31/12 as 22h de Brasilia: em UTC ja e janeiro. */
    expect((await read([], {}, new Date('2027-01-01T01:00:00.000Z'))).period).toMatchObject({
      month: '2026-12',
      to: '2026-12-31',
      isPartial: true,
    })
    await expect(read(everyone, { month: '2027-01' })).rejects.toThrow('ainda não começou')
  })

  it('M6: teste que vence sem assinar nao e perda, e loja sem assinatura nao entra', async () => {
    const testou = company('Testou', '2026-11-20', {
      subscription: subscription('completo', ['2026-11-20', 'trial'], ['2026-12-04', 'restricted']),
    })
    expect(await counted('M6', [testou, oficina])).toMatchObject({
      reason: 'no_active_subscriptions',
    })
    /* Teste nao paga mensalidade: tambem nao ha sobre o que medir a M7. */
    expect(await counted('M7', [testou])).toMatchObject({ reason: 'no_subscription_fee' })
  })

  it('M6: bloqueada e regularizada no mesmo mes ainda foi bloqueada no mes', async () => {
    const voltou = company('Voltou', '2026-10-01', {
      subscription: subscription(
        'completo',
        ['2026-10-01', 'active'],
        ['2026-12-03', 'restricted'],
        ['2026-12-05', 'active'],
      ),
    })
    expect(await counted('M6', [voltou])).toMatchObject({ of: [1, 1] })
    /* Em janeiro ela ja comeca ativa, e nada aconteceu. */
    expect(await counted('M6', [voltou], {}, noon('2027-01-10'))).toMatchObject({ of: [0, 1] })
  })

  it('M7: loja pagante que nao usou o Buddy entra com a mensalidade', async () => {
    const semUso = { ...padaria, companyId: 'outra', aiTurns: [] }
    expect(await counted('M7', [padaria, semUso])).toMatchObject({ of: [216_000, 178_000_000] })
  })
})

describe('lojas de teste e custo de IA', () => {
  it('por padrao so as reais; com o filtro, so as de teste', async () => {
    const reais = await read(everyone)
    expect(reais.storeCounts).toEqual({ real: 4, test: 1 })
    expect(reais.funnel.map((f) => f.companyName)).not.toContain('Loja do time')

    const teste = await read(everyone, { stores: 'test' })
    expect(teste.funnel.map((f) => f.companyName)).toEqual(['Loja do time'])
    expect(await counted('M2', everyone, { stores: 'test' })).toEqual({ value: 1, of: [100, 100] })
    expect(teste.aiUsage.total.turns).toBe(50)
  })

  it('no mes antigo contam so as lojas que ja existiam; o funil e sempre o de agora — TRI-011', async () => {
    const novata = company('Novata', '2026-12-10')
    const deTeste = { ...company('Teste novo', '2026-12-11'), isTest: true }
    const antiga = company('Antiga', '2026-10-05')
    const stores = [novata, deTeste, antiga]

    const passado = await read(stores, { month: '2026-11' })
    expect(passado.storeCounts).toEqual({ real: 1, test: 0 })
    expect(passado.funnel).toHaveLength(2)
    expect((await read(stores)).storeCounts).toEqual({ real: 2, test: 1 })
  })

  it('o custo por loja mostra a conta inteira, e separa a parte do suporte', async () => {
    const { aiUsage } = await read(everyone)
    expect(aiUsage.byCompany.map((c) => c.companyName)).toEqual(['Padaria', 'Mercado'])
    expect(aiUsage.byCompany[0]).toMatchObject({
      usage: {
        turns: 15,
        costUsdMicros: 49_000,
        unpricedTurns: 0,
        inputTokens: 500,
        outputTokens: 50,
        /* 6.000 + 4.000 + 3 x 1.000, sobre 15. */
        averageDurationMs: 867,
      },
      platformAdminUsage: { turns: 5, costUsdMicros: 9_000 },
      costShare: { status: 'ok', numerator: 216_000, denominator: 89_000_000 },
    })
    expect(aiUsage.total).toMatchObject({ turns: 19, costUsdMicros: 59_000, unpricedTurns: 1 })
    expect(aiUsage.platformAdminTotal).toMatchObject({ turns: 5, costUsdMicros: 9_000 })
  })
})

describe('quem pode', () => {
  it('quem nao e Super Admin nao le nem marca, e nada chega ao banco', async () => {
    const d = deps(everyone)
    await expect(readPlatformMetrics(d, 'dona', { stores: 'real' }, TODAY)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    await expect(markTestCompany(d, 'dona', padaria.companyId, true)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    expect(d.marks).toEqual([])
  })

  it('marcar loja que nao existe responde nao encontrada', async () => {
    await expect(markTestCompany(deps(everyone), 'super', 'nenhuma', true)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
  })
})
