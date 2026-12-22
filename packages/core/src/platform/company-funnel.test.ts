import { describe, expect, it } from 'vitest'
import type { CompanyMetricFacts } from '../ports/platform-metrics.js'
import { companyFunnel } from './company-funnel.js'
import { aiTurns, company, noon, product, sale, subscription } from './metrics-fixtures.js'
import { readUsageDigest } from './usage-digest.js'

const TZ = 'America/Sao_Paulo'
const TODAY = '2026-12-22'

const at = (c: CompanyMetricFacts, today = TODAY) => {
  const { currentStep, daysStalled } = companyFunnel(c, today, TZ)
  return [currentStep, daysStalled]
}

const semProduto = company('Sem produto', '2026-12-10', { dataCompletedAt: noon('2026-12-19') })
const comProduto = company('Com produto', '2026-12-10', {
  dataCompletedAt: noon('2026-12-10'),
  products: [product('2026-12-12'), product('2026-12-11', { isByPlatformAdmin: true })],
})

describe('o funil por loja — FR-025', () => {
  it('cadastro completo e sem produto ha 3 dias: parada em primeiro produto, ha 3 dias', () => {
    expect(at(semProduto)).toEqual(['first_product', 3])
  })

  it('cada etapa tem a data dela, e a espera conta da ultima cumprida', () => {
    expect(at(company('Nova', '2026-12-20'))).toEqual(['company_data_completed', 2])
    expect(at(comProduto)).toEqual(['first_sale', 10])
    expect(companyFunnel(comProduto, TODAY, TZ).steps).toEqual([
      { step: 'account_created', completedAt: '2026-12-10T15:00:00.000Z' },
      { step: 'company_data_completed', completedAt: '2026-12-10T15:00:00.000Z' },
      /* O produto de 11/12 foi o suporte que cadastrou. */
      { step: 'first_product', completedAt: '2026-12-12T15:00:00.000Z' },
      { step: 'first_sale', completedAt: null },
      { step: 'second_week_sale', completedAt: null },
    ])
  })

  it('quem vende sem ter completado o cadastro pulou a etapa, e nao esta parado nela', () => {
    const c = company('Vende', '2026-12-01', { sales: [sale('2026-12-20')] })
    expect(at(c)).toEqual(['second_week_sale', 0])
    expect(companyFunnel(c, TODAY, TZ).steps[1]?.completedAt).toBeNull()
  })

  it('a segunda semana comeca no 8o dia, e a espera so conta dali', () => {
    const vendeuUmaVez = company('Uma vez', '2026-12-01', {
      sales: [sale('2026-12-05'), sale('2026-12-11')],
    })
    /* 8o dia = 12/12. */
    expect(at(vendeuUmaVez, '2026-12-12')).toEqual(['second_week_sale', 0])
    expect(at(vendeuUmaVez)).toEqual(['second_week_sale', 10])

    const voltou = { ...vendeuUmaVez, sales: [sale('2026-12-05'), sale('2026-12-12')] }
    expect(at(voltou)).toEqual([null, null])
  })

  it('quem voltou bem depois da segunda semana tambem conclui', () => {
    const c = company('Tardia', '2026-10-01', { sales: [sale('2026-10-02'), sale('2026-12-01')] })
    expect(companyFunnel(c, TODAY, TZ).steps[4]?.completedAt).toBe('2026-12-01T15:00:00.000Z')
  })

  it('venda cancelada, devolvida ou do suporte nao e primeira venda', () => {
    const c = {
      ...comProduto,
      sales: [
        sale('2026-12-13', { status: 'cancelled' }),
        sale('2026-12-14', { status: 'returned' }),
        sale('2026-12-15', { isByPlatformAdmin: true }),
      ],
    }
    expect(at(c)).toEqual(['first_sale', 10])
  })

  it('o dia vira a meia-noite da loja: 22h de 19/12 em Brasilia sao 3 dias', () => {
    const c = { ...semProduto, dataCompletedAt: new Date('2026-12-20T01:00:00.000Z') }
    expect(at(c)).toEqual(['first_product', 3])
  })

  it('loja encerrada mostra onde parou, sem dias: nao ha para quem ligar', () => {
    const { currentStep, daysStalled, isClosed } = companyFunnel(
      { ...semProduto, subscription: subscription('completo', ['2026-12-20', 'cancelled']) },
      TODAY,
      TZ,
    )
    expect([currentStep, daysStalled, isClosed]).toEqual(['first_product', null, true])
    expect(at({ ...semProduto, isActive: false })[1]).toBeNull()
    expect(at({ ...semProduto, deletedAt: noon(TODAY) })[1]).toBeNull()
  })
})

describe('o que o resumo semanal le — NR-406', () => {
  const lojas = [
    { ...comProduto, aiTurns: [aiTurns({ turns: 2, costUsdMicros: 700 })] },
    semProduto,
    company('Encerrada', '2026-11-01', { isActive: false }),
    company('Do time', '2026-11-01', {
      isTest: true,
      aiTurns: [aiTurns({ turns: 3, costUsdMicros: 300, unpricedTurns: 1 })],
    }),
  ]

  const digest = (minDaysStalled: number) =>
    readUsageDigest(
      {
        timeZone: TZ,
        listCompanyIds: async () => [...lojas.map((l) => l.companyId), 'apagada'],
        companyMetrics: {
          factsOf: async (id) => lojas.find((l) => l.companyId === id),
        },
      },
      { from: '2026-12-14', to: '2026-12-20', minDaysStalled },
      noon(TODAY),
    )

  it('soma o custo de todas as lojas, inclusive as de teste, e conta os sem preco', async () => {
    const { aiUsage, aiUsageByCompany } = await digest(1)
    expect(aiUsage).toMatchObject({ turns: 5, costUsdMicros: 1_000, unpricedTurns: 1 })
    expect(aiUsageByCompany.map((c) => [c.companyId, c.usage.costUsdMicros])).toEqual([
      ['id-Com produto', 700],
      ['id-Do time', 300],
    ])
  })

  it('lista as reais paradas ha tempo bastante, sem nome de loja', async () => {
    expect((await digest(3)).stalledCompanies).toEqual([
      { companyId: 'id-Com produto', step: 'first_sale', daysStalled: 10 },
      { companyId: 'id-Sem produto', step: 'first_product', daysStalled: 3 },
    ])
    expect((await digest(4)).stalledCompanies).toHaveLength(1)
  })
})
