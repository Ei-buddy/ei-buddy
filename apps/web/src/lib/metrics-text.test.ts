import {
  metricNoDataReasonSchema,
  type AiUsage,
  type CompanyFunnel,
  type PlatformMetric,
} from '@na-regua/contracts'
import { describe, expect, it } from 'vitest'
import { monthsToChoose } from './metrics-api'
import {
  describeCompanyCostShare,
  describeCost,
  describeFunnelStatus,
  describeMetric,
  describePeriod,
  describeStores,
  formatBrlMicros,
  formatDuration,
  formatShare,
  formatUsdMicros,
  funnelStepTexts,
  NO_DATA,
} from './metrics-text'

/* O `Intl` separa a moeda com espaco que nao quebra: a tela mostra igual. */
const plain = (text: string | null) => text?.replaceAll('\u00a0', ' ') ?? null

const base = {
  definition: 'Uma definição.',
  unit: 'share',
  numeratorUnit: 'stores',
  denominatorUnit: 'stores',
} as const

const measured = (
  id: PlatformMetric['id'],
  numerator: number,
  denominator: number,
  extra: { value?: number; unit?: PlatformMetric['unit'] } = {},
): PlatformMetric => ({
  ...base,
  id,
  status: 'ok',
  numerator,
  denominator,
  value: numerator / denominator,
  ...extra,
})

describe('o numero de cada metrica vem com a contagem — FR-024', () => {
  it.each([
    [measured('M1', 2, 3), '66,7%', '2 de 3 lojas'],
    [measured('M1', 1, 1), '100%', '1 de 1 loja'],
    [measured('M1', 0, 3), '0%', '0 de 3 lojas'],
    [measured('M2', 5, 1_200), '0,4%', '5 de 1.200 vendas'],
    [
      measured('M3', 1, 3, { unit: 'seconds', value: 184_000 }),
      '2 dias e 3 horas',
      '1 de 3 lojas já vendeu',
    ],
    [
      measured('M4', 25, 2, { unit: 'sales_per_week' }),
      '12,5 por semana',
      '25 vendas em 2 semanas com venda, somando as lojas',
    ],
    [measured('M5', 9, 10), '90%', '9 de 10 mensagens'],
    [measured('M6', 1, 4), '25%', '1 de 4 assinaturas'],
    [measured('M7', 5_400_000, 99_900_000), '5,4%', 'R$ 5,40 de R$ 99,90 em mensalidades'],
  ])('%#: %s', (metric, value, count) => {
    const text = describeMetric(metric)
    expect([text.value, plain(text.count), text.note]).toEqual([value, count, null])
  })

  it('a M7 com mensagem sem preco e um piso, e diz isso', () => {
    expect(describeMetric(measured('M7', 1, 4), 3)).toMatchObject({
      value: 'ao menos 25%',
      note: 'Fora da conta: 3 mensagens sem preço conhecido. O custo real é maior.',
    })
    /* As mensagens sem preco nao mexem nas outras. */
    expect(describeMetric(measured('M5', 1, 4), 3).note).toBeNull()
  })
})

describe('sem dado', () => {
  const without = (reason: string, numerator: number | null, denominator: number) =>
    ({ ...base, id: 'M7', status: 'no_data', reason, numerator, denominator }) as PlatformMetric

  it.each(metricNoDataReasonSchema.options)('%s: nem 0%, nem traco, e com o motivo', (reason) => {
    const { value, count, note } = describeMetric(without(reason, null, 0))
    expect(value).toBe(NO_DATA)
    expect(count).toBeNull()
    expect(note).toMatch(/^[A-Z].{15,}\.$/)
  })

  it('a contagem aparece quando existe: ninguem vendeu, mas ha lojas', () => {
    const m3 = { ...without('no_first_sale', 0, 3), id: 'M3' } as PlatformMetric
    expect(describeMetric(m3).count).toBe('0 de 3 lojas já venderam')
  })
})

describe('dinheiro e tempo', () => {
  it('dolar e real nunca se confundem, e valor pequeno nao vira zero', () => {
    expect([0, 30, 12_345, 999_000, 12_340_000].map((v) => plain(formatUsdMicros(v)))).toEqual([
      'US$ 0,00',
      'menos de US$ 0,0001',
      'US$ 0,0123',
      'US$ 0,9990',
      'US$ 12,34',
    ])
    expect([0, 100, 5_400_000].map((v) => plain(formatBrlMicros(v)))).toEqual([
      'R$ 0,00',
      'menos de R$ 0,01',
      'R$ 5,40',
    ])
  })

  it('arredondar nao apaga a diferenca para 0% e 100%', () => {
    expect([0, 0.0001, 0.9999, 1, 1.5].map(formatShare)).toEqual([
      '0%',
      'menos de 0,1%',
      'mais de 99,9%',
      '100%',
      '150%',
    ])
  })

  it.each([
    [10, 'menos de 1 minuto'],
    [60, '1 minuto'],
    [3_599, '1 hora'],
    [5_400, '1 hora e 30 minutos'],
    [86_400, '1 dia'],
    [86_400 + 120, '1 dia'],
  ])('%i segundos: %s', (seconds, text) => expect(formatDuration(seconds)).toBe(text))

  const usage = (changes: Partial<AiUsage>): AiUsage => ({
    turns: 10,
    inputTokens: 0,
    outputTokens: 0,
    averageDurationMs: null,
    costUsdMicros: 20_000,
    unpricedTurns: 0,
    ...changes,
  })

  it('o que nao tem preco aparece, em vez de sumir na soma', () => {
    const texts = [
      usage({}),
      usage({ unpricedTurns: 4 }),
      usage({ unpricedTurns: 10, costUsdMicros: null }),
    ].map(describeCost)
    expect(texts.map((t) => [plain(t.value), t.note])).toEqual([
      ['US$ 0,0200', null],
      ['ao menos US$ 0,0200', '4 mensagens sem preço conhecido, de 10'],
      ['Sem preço', '10 mensagens sem preço conhecido'],
    ])
  })
})

describe('a M7 de uma loja', () => {
  const usage = (turns: number, unpricedTurns: number): AiUsage => ({
    turns,
    inputTokens: 0,
    outputTokens: 0,
    averageDurationMs: 100,
    costUsdMicros: 1,
    unpricedTurns,
  })
  const company = { companyId: 'x', companyName: 'Loja', usage: usage(5, 3) }

  it('conta so as mensagens sem preco da propria loja, sem as do Super Admin', () => {
    const costShare = measured('M7', 1, 4)
    expect(
      describeCompanyCostShare({ ...company, platformAdminUsage: usage(2, 2), costShare }).note,
    ).toContain('Fora da conta: 1 mensagem sem preço')
    expect(
      describeCompanyCostShare({ ...company, platformAdminUsage: usage(3, 3), costShare }).note,
    ).toBeNull()
  })

  it('sem mensalidade: fala desta loja, e nao de todas', () => {
    const costShare: PlatformMetric = {
      ...base,
      id: 'M7',
      status: 'no_data',
      reason: 'no_subscription_fee',
      numerator: null,
      denominator: 0,
    }
    expect(
      describeCompanyCostShare({ ...company, platformAdminUsage: usage(0, 0), costShare }),
    ).toEqual({ value: NO_DATA, count: null, note: 'Loja sem mensalidade no mês.' })
  })
})

describe('funil por loja — FR-025', () => {
  const company = (changes: Partial<CompanyFunnel>): CompanyFunnel => ({
    companyId: '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b01',
    companyName: 'Loja',
    isTest: false,
    isClosed: false,
    steps: [],
    currentStep: 'first_product',
    daysStalled: 3,
    ...changes,
  })

  it.each([
    [{}, 'Primeiro produto', 'parada há 3 dias', true],
    [{ daysStalled: 1 }, 'Primeiro produto', 'parada há 1 dia', true],
    [{ daysStalled: 0 }, 'Primeiro produto', 'nesta etapa desde hoje', false],
    [
      { currentStep: 'second_week_sale', daysStalled: 0 },
      'Venda na segunda semana',
      'ainda no prazo',
      false,
    ],
    [
      { currentStep: null, daysStalled: null },
      'Concluiu o funil',
      'vendeu na segunda semana',
      false,
    ],
    [{ isClosed: true, daysStalled: null }, 'Conta encerrada', 'fora do funil', false],
  ] as const)('%o', (changes, title, detail, isStalled) => {
    expect(describeFunnelStatus(company(changes))).toEqual({ title, detail, isStalled })
  })

  it('a etapa que ficou para tras sem data foi pulada; a da frente ainda nao veio', () => {
    const steps: CompanyFunnel['steps'] = [
      { step: 'account_created', completedAt: '2026-12-01T15:00:00.000Z' },
      { step: 'company_data_completed', completedAt: null },
      { step: 'first_product', completedAt: '2026-12-02T15:00:00.000Z' },
      { step: 'first_sale', completedAt: null },
      { step: 'second_week_sale', completedAt: null },
    ]
    expect(funnelStepTexts(steps).map((s) => s.text)).toEqual([
      '01/12/2026',
      'pulou',
      '02/12/2026',
      'ainda não',
      'ainda não',
    ])
  })
})

describe('periodo e lojas', () => {
  it('o mes em andamento avisa que e parcial', () => {
    const period = { month: '2026-12', from: '2026-12-01', to: '2026-12-22' }
    expect(describePeriod({ ...period, isPartial: true })).toBe(
      'Mês em andamento: dezembro de 2026 só foi contado até 22/12/2026. Os números são parciais e ainda vão mudar.',
    )
    expect(describePeriod({ ...period, to: '2026-12-31', isPartial: false })).toBe(
      'Mês fechado: de 01/12/2026 a 31/12/2026.',
    )
  })

  it.each([
    [
      { real: 3, test: 1 },
      'real',
      '3 lojas reais entram na conta. 1 loja ficou de fora por ser de teste.',
    ],
    [
      { real: 1, test: 2 },
      'real',
      '1 loja real entra na conta. 2 lojas ficaram de fora por serem de teste.',
    ],
    [
      { real: 2, test: 1 },
      'test',
      '1 loja de teste entra na conta. 2 lojas ficaram de fora por serem reais.',
    ],
    [{ real: 2, test: 0 }, 'real', '2 lojas reais entram na conta. Nenhuma ficou de fora.'],
  ] as const)('%o, filtro %s', (counts, stores, text) =>
    expect(describeStores(counts, stores)).toBe(text),
  )

  it('os meses comecam no corrente, no fuso da loja, e atravessam o ano', () => {
    /* 1h de 1o de janeiro em Londres ainda e dezembro em Sao Paulo. */
    const months = monthsToChoose(new Date('2027-01-01T01:00:00.000Z'))
    expect(months.slice(0, 2)).toEqual(['2026-12', '2026-11'])
    expect(months.at(-1)).toBe('2025-12')
    expect(new Set(months).size).toBe(13)
  })
})
