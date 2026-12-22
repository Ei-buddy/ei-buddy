import { z } from 'zod'
import { idSchema } from '../common/primitives.js'

/**
 * As metricas do produto e o funil por loja — spec 014, FR-021 a FR-025.
 *
 * Todo numero sai com o que foi contado (numerador e denominador) e com um
 * estado: `no_data` existe para a tela nunca mostrar 0% onde nada foi medido.
 */

/** `real` por padrao: as lojas do time distorceriam os numeros. */
export const metricStoresSchema = z.enum(['real', 'test'], {
  error: 'Escolha entre lojas reais e de teste.',
})
export type MetricStores = z.infer<typeof metricStoresSchema>

export const platformMetricsQuerySchema = z
  .object({
    /** `AAAA-MM`. Ausente = o mes corrente, no fuso da loja. */
    month: z
      .string()
      .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Informe o mês como AAAA-MM.')
      .optional(),
    stores: metricStoresSchema.default('real'),
  })
  .strict()
export type PlatformMetricsQuery = z.infer<typeof platformMetricsQuerySchema>

export const testCompanyInputSchema = z.object({ isTest: z.boolean() }).strict()
export type TestCompanyInput = z.infer<typeof testCompanyInputSchema>

export const metricIdSchema = z.enum(['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7'])
export type MetricId = z.infer<typeof metricIdSchema>

/** `share` vai de 0 a 1 (a M7 pode passar de 1); `seconds` e um tempo; `sales_per_week`, uma media. */
export const metricUnitSchema = z.enum(['share', 'seconds', 'sales_per_week'])
export type MetricUnit = z.infer<typeof metricUnitSchema>

/** O que o numerador e o denominador contam. `brl_micros` sao milionesimos de real. */
export const metricCountSchema = z.enum([
  'stores',
  'sales',
  'store_weeks',
  'turns',
  'subscriptions',
  'brl_micros',
])
export type MetricCount = z.infer<typeof metricCountSchema>

export const metricNoDataReasonSchema = z.enum([
  /** Nenhuma loja completou 30 dias. */
  'no_store_old_enough',
  'no_sales',
  'no_first_sale',
  /** Nenhuma semana fechada termina no periodo. */
  'no_complete_week',
  'no_turns',
  /** Todos os turnos estao sem preco: o custo e desconhecido, e nao zero. */
  'no_priced_turns',
  'no_active_subscriptions',
  /** Nenhuma loja pagante no mes. */
  'no_subscription_fee',
  /** `USD_BRL_RATE` nao foi configurada. */
  'no_exchange_rate',
])
export type MetricNoDataReason = z.infer<typeof metricNoDataReasonSchema>

const metricBase = {
  id: metricIdSchema,
  /** A frase que a tela mostra ao lado do numero (FR-024). */
  definition: z.string(),
  unit: metricUnitSchema,
  numeratorUnit: metricCountSchema,
  denominatorUnit: metricCountSchema,
  denominator: z.number().int(),
}

export const platformMetricSchema = z.discriminatedUnion('status', [
  z.object({
    ...metricBase,
    status: z.literal('ok'),
    value: z.number(),
    numerator: z.number().int(),
  }),
  z.object({
    ...metricBase,
    status: z.literal('no_data'),
    reason: metricNoDataReasonSchema,
    /** Nulo quando nem a contagem e conhecida (custo sem cotacao ou sem preco). */
    numerator: z.number().int().nullable(),
  }),
])
export type PlatformMetric = z.infer<typeof platformMetricSchema>

export const funnelStepSchema = z.enum([
  'account_created',
  'company_data_completed',
  'first_product',
  'first_sale',
  'second_week_sale',
])
export type FunnelStep = z.infer<typeof funnelStepSchema>

export const companyFunnelSchema = z.object({
  companyId: idSchema,
  companyName: z.string(),
  isTest: z.boolean(),
  isClosed: z.boolean(),
  /** As cinco etapas, na ordem. Data nula = ainda nao aconteceu, ou foi pulada. */
  steps: z.array(z.object({ step: funnelStepSchema, completedAt: z.string().nullable() })),
  /** A etapa que a loja ainda precisa cumprir. Nula = concluiu o funil. */
  currentStep: funnelStepSchema.nullable(),
  /** Nulo para quem concluiu o funil ou encerrou a conta. */
  daysStalled: z.number().int().nullable(),
})
export type CompanyFunnel = z.infer<typeof companyFunnelSchema>

export const aiUsageSchema = z.object({
  turns: z.number().int(),
  inputTokens: z.number().int(),
  outputTokens: z.number().int(),
  /** Nulo sem turno nenhum. */
  averageDurationMs: z.number().int().nullable(),
  /** Nulo quando ha turnos e nenhum tem preco. */
  costUsdMicros: z.number().int().nullable(),
  /** Acima de zero, o custo e um PISO: estes turnos ficaram fora da soma. */
  unpricedTurns: z.number().int(),
})
export type AiUsage = z.infer<typeof aiUsageSchema>

export const companyAiUsageSchema = z.object({
  companyId: idSchema,
  companyName: z.string(),
  /** Tudo o que a loja gastou no periodo, inclusive em sessao de Super Admin. */
  usage: aiUsageSchema,
  /** A parte de `usage` feita em sessao de Super Admin, fora da M5 e da M7. */
  platformAdminUsage: aiUsageSchema,
  /** A M7 desta loja. */
  costShare: platformMetricSchema,
})
export type CompanyAiUsage = z.infer<typeof companyAiUsageSchema>

export const platformMetricsOutputSchema = z.object({
  period: z.object({
    month: z.string(),
    from: z.string(),
    /** Ultimo dia contado: hoje, no mes corrente. */
    to: z.string(),
    /** O mes ainda nao fechou: contagem e custo vao crescer. */
    isPartial: z.boolean(),
  }),
  stores: metricStoresSchema,
  /** Quantas lojas existem em cada lado do filtro, para a tela explicar o vazio. */
  storeCounts: z.object({ real: z.number().int(), test: z.number().int() }),
  /** M1 a M7, nesta ordem. */
  metrics: z.array(platformMetricSchema),
  /** Retrato de agora, qualquer que seja o mes pedido. Mais paradas primeiro. */
  funnel: z.array(companyFunnelSchema),
  aiUsage: z.object({
    total: aiUsageSchema,
    platformAdminTotal: aiUsageSchema,
    /** So as lojas que usaram o Buddy no periodo, da mais cara para a mais barata. */
    byCompany: z.array(companyAiUsageSchema),
  }),
})
export type PlatformMetricsOutput = z.infer<typeof platformMetricsOutputSchema>
