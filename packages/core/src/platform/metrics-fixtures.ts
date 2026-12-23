import type {
  AiTurnFacts,
  CompanyMetricFacts,
  ProductFacts,
  SaleFacts,
} from '../ports/platform-metrics.js'

/** Lojas sinteticas dos testes de metricas. Nao sai do pacote. */

/** Meio-dia em Brasilia, para o dia nao depender do fuso onde o teste nao trata dele. */
export const noon = (day: string): Date => new Date(`${day}T15:00:00.000Z`)

export const sale = (day: string, over: Partial<SaleFacts> = {}): SaleFacts => ({
  day,
  channel: 'app',
  status: 'settled',
  isByPlatformAdmin: false,
  isBeforeAccount: false,
  count: 1,
  firstAt: noon(day),
  ...over,
})

export const product = (day: string, over: Partial<ProductFacts> = {}): ProductFacts => ({
  isByPlatformAdmin: false,
  firstAt: noon(day),
  ...over,
})

export const aiTurns = (over: Partial<AiTurnFacts> = {}): AiTurnFacts => ({
  outcome: 'answered',
  isByPlatformAdmin: false,
  turns: 1,
  inputTokens: 100,
  outputTokens: 10,
  durationMs: 1_000,
  costUsdMicros: 0,
  unpricedTurns: 0,
  ...over,
})

export const subscription = (
  planCode: string,
  ...changes: readonly (readonly [
    day: string,
    status: NonNullable<CompanyMetricFacts['subscription']>['status'],
  ])[]
): NonNullable<CompanyMetricFacts['subscription']> => ({
  planCode,
  status: changes.at(-1)?.[1] ?? 'trial',
  statusChanges: changes.map(([day, status]) => ({ status, changedAt: noon(day) })),
})

export const company = (
  companyName: string,
  createdOn: string,
  over: Partial<CompanyMetricFacts> = {},
): CompanyMetricFacts => ({
  companyId: `id-${companyName}`,
  companyName,
  isTest: false,
  isActive: true,
  deletedAt: null,
  createdAt: noon(createdOn),
  dataCompletedAt: null,
  subscription: null,
  sales: [],
  products: [],
  aiTurns: [],
  ...over,
})
