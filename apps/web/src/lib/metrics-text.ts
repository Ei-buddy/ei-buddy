import type {
  AiUsage,
  CompanyAiUsage,
  CompanyFunnel,
  FunnelStep,
  MetricId,
  MetricNoDataReason,
  MetricStores,
  PlatformMetric,
  PlatformMetricsOutput,
} from '@na-regua/contracts'
import { competenciaPorExtenso } from './competencia'
import { formatDate } from './format'
import { plural, quantos } from './plural'

/**
 * As palavras da tela "Metricas" — NR-411.
 *
 * Duas regras valem para tudo aqui: o que nao foi medido nunca vira zero, e o
 * que existe mas e pequeno tambem nao. Dolar e real saem sempre com a moeda.
 */

export const NO_DATA = 'Ainda sem dados'

export const METRIC_NAMES: Record<MetricId, string> = {
  M1: 'Lojas ativas depois de 30 dias',
  M2: 'Vendas pelo WhatsApp',
  M3: 'Tempo até a primeira venda',
  M4: 'Vendas por loja, por semana',
  M5: 'Buddy sem correção',
  M6: 'Assinaturas perdidas no mês',
  M7: 'Custo de IA sobre a mensalidade',
}

/* ------------------------------------------------------------------ *
 * Numeros
 * ------------------------------------------------------------------ */

const MICROS = 1_000_000

const percent = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 1 })
const decimal = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 })
const currency = (code: 'BRL' | 'USD', digits: number) =>
  new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: code,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })
const brl = currency('BRL', 2)
const usd = currency('USD', 2)
/** Uma mensagem custa menos de um centavo: com duas casas, tudo pareceria gratis. */
const smallUsd = currency('USD', 4)

export function formatShare(share: number): string {
  if (share > 0 && share < 0.0005) return 'menos de 0,1%'
  if (share < 1 && share >= 0.9995) return 'mais de 99,9%'
  return percent.format(share)
}

export function formatUsdMicros(micros: number): string {
  if (micros === 0 || micros >= MICROS) return usd.format(micros / MICROS)
  return micros < 50 ? `menos de ${smallUsd.format(0.0001)}` : smallUsd.format(micros / MICROS)
}

export function formatBrlMicros(micros: number): string {
  return micros > 0 && micros < 5_000 ? `menos de ${brl.format(0.01)}` : brl.format(micros / MICROS)
}

/** As duas maiores unidades: "2 dias e 3 horas", "12 minutos". */
export function formatDuration(seconds: number): string {
  const minutes = Math.round(seconds / 60)
  if (minutes < 1) return 'menos de 1 minuto'
  const parts = [
    [Math.floor(minutes / 1_440), 'dia'],
    [Math.floor((minutes % 1_440) / 60), 'hora'],
    [minutes % 60, 'minuto'],
  ] as const
  const largest = parts.findIndex(([amount]) => amount > 0)
  return parts
    .slice(largest, largest + 2)
    .filter(([amount]) => amount > 0)
    .map(([amount, unit]) => quantos(amount, unit))
    .join(' e ')
}

/* ------------------------------------------------------------------ *
 * M1 a M7
 * ------------------------------------------------------------------ */

const REASONS: Record<MetricNoDataReason, string> = {
  no_store_old_enough: 'Nenhuma loja completou 30 dias de conta até o fim do período.',
  no_sales: 'Nenhuma venda no mês.',
  no_first_sale: 'Nenhuma loja fez a primeira venda até o fim do período.',
  no_complete_week: 'Nenhuma semana, de segunda a domingo, terminou dentro do período.',
  no_turns: 'Nenhuma loja falou com o Buddy no mês.',
  no_priced_turns:
    'Nenhuma mensagem do mês tem preço conhecido, então não dá para calcular o custo.',
  no_active_subscriptions: 'Nenhuma assinatura paga estava ativa no início do mês.',
  no_subscription_fee: 'Nenhuma loja com mensalidade no mês.',
  no_exchange_rate: 'Falta configurar a cotação do dólar no servidor (USD_BRL_RATE).',
}

/** Onde o mesmo motivo quer dizer outra coisa, porque a metrica olha outro recorte. */
const REASONS_BY_METRIC: Partial<Record<`${MetricId}:${MetricNoDataReason}`, string>> = {
  'M4:no_sales': 'Nenhuma venda nas semanas que já fecharam.',
  'M7:no_turns': 'Nenhuma loja com mensalidade falou com o Buddy no mês.',
}

function valueText(metric: PlatformMetric & { status: 'ok' }): string {
  if (metric.unit === 'seconds') return formatDuration(metric.value)
  if (metric.unit === 'sales_per_week') return `${decimal.format(metric.value)} por semana`
  return formatShare(metric.value)
}

/** "2 de 3 lojas": o que foi contado. Nulo quando nao havia o que contar. */
function countText({ id, numerator, denominator }: PlatformMetric): string | null {
  if (numerator === null || denominator === 0) return null
  const outOf = (one: string, many?: string) =>
    `${numerator.toLocaleString('pt-BR')} de ${quantos(denominator, one, many)}`

  const texts: Record<MetricId, () => string> = {
    M1: () => outOf('loja'),
    M2: () => outOf('venda'),
    M3: () => `${outOf('loja')} já ${plural(numerator, 'vendeu', 'venderam')}`,
    M4: () =>
      `${quantos(numerator, 'venda')} em ${quantos(denominator, 'semana')} com venda, somando as lojas`,
    M5: () => outOf('mensagem', 'mensagens'),
    M6: () => outOf('assinatura'),
    M7: () => `${formatBrlMicros(numerator)} de ${formatBrlMicros(denominator)} em mensalidades`,
  }
  return texts[id]()
}

export type MetricText = {
  readonly value: string
  readonly count: string | null
  /** Por que nao ha numero, ou o que falta nele. */
  readonly note: string | null
}

/** `unpricedTurns`: as mensagens sem preco que ficaram fora do custo da M7. */
export function describeMetric(metric: PlatformMetric, unpricedTurns = 0): MetricText {
  if (metric.status === 'no_data') {
    return {
      value: NO_DATA,
      count: countText(metric),
      note: REASONS_BY_METRIC[`${metric.id}:${metric.reason}`] ?? REASONS[metric.reason],
    }
  }
  const isFloor = metric.id === 'M7' && unpricedTurns > 0
  return {
    value: isFloor ? `ao menos ${valueText(metric)}` : valueText(metric),
    count: countText(metric),
    note: isFloor ? `Fora da conta: ${unpricedText(unpricedTurns)}. O custo real é maior.` : null,
  }
}

/* ------------------------------------------------------------------ *
 * Custo de IA
 * ------------------------------------------------------------------ */

const unpricedText = (turns: number): string =>
  `${quantos(turns, 'mensagem', 'mensagens')} sem preço conhecido`

export function describeCost({ costUsdMicros, unpricedTurns, turns }: AiUsage): {
  readonly value: string
  readonly note: string | null
} {
  if (costUsdMicros === null) return { value: 'Sem preço', note: unpricedText(turns) }
  if (unpricedTurns === 0) return { value: formatUsdMicros(costUsdMicros), note: null }
  return {
    value: `ao menos ${formatUsdMicros(costUsdMicros)}`,
    note: `${unpricedText(unpricedTurns)}, de ${turns.toLocaleString('pt-BR')}`,
  }
}

/**
 * As mensagens sem preco das lojas que entram na M7: as pagantes, sem as
 * sessoes de Super Admin.
 */
export const unpricedTurnsInCostShare = (companies: readonly CompanyAiUsage[]): number =>
  companies
    .filter((c) => c.costShare.denominator > 0)
    .reduce((sum, c) => sum + c.usage.unpricedTurns - c.platformAdminUsage.unpricedTurns, 0)

export const averageDurationText = ({ averageDurationMs }: AiUsage): string =>
  averageDurationMs === null
    ? NO_DATA
    : `${decimal.format(Math.max(averageDurationMs, 100) / 1_000)} s`

/** A M7 de uma loja so, onde "nenhuma loja" nao faria sentido. */
const REASONS_OF_ONE_STORE: Partial<Record<MetricNoDataReason, string>> = {
  no_subscription_fee: 'Loja sem mensalidade no mês.',
  no_turns: 'A loja não falou com o Buddy no mês, só o Super Admin.',
}

export function describeCompanyCostShare(company: CompanyAiUsage): MetricText {
  const { costShare } = company
  const text = describeMetric(costShare, unpricedTurnsInCostShare([company]))
  if (costShare.status === 'ok') return text
  return { ...text, note: REASONS_OF_ONE_STORE[costShare.reason] ?? text.note }
}

/* ------------------------------------------------------------------ *
 * Funil
 * ------------------------------------------------------------------ */

export const FUNNEL_STEP_NAMES: Record<FunnelStep, string> = {
  account_created: 'Conta criada',
  company_data_completed: 'Dados da empresa completos',
  first_product: 'Primeiro produto',
  first_sale: 'Primeira venda',
  second_week_sale: 'Venda na segunda semana',
}

export type FunnelStatus = {
  readonly title: string
  readonly detail: string
  readonly isStalled: boolean
}

export function describeFunnelStatus(company: CompanyFunnel): FunnelStatus {
  const { currentStep, daysStalled, isClosed } = company
  if (isClosed) return { title: 'Conta encerrada', detail: 'fora do funil', isStalled: false }
  if (currentStep === null) {
    return { title: 'Concluiu o funil', detail: 'vendeu na segunda semana', isStalled: false }
  }
  const title = FUNNEL_STEP_NAMES[currentStep]
  if (daysStalled !== null && daysStalled > 0) {
    return { title, detail: `parada há ${quantos(daysStalled, 'dia')}`, isStalled: true }
  }
  /* A espera pela segunda semana so comeca quando ela pode ser cumprida. */
  return {
    title,
    detail: currentStep === 'second_week_sale' ? 'ainda no prazo' : 'nesta etapa desde hoje',
    isStalled: false,
  }
}

/** A data de cada etapa. A que ficou para tras sem data foi pulada, e nao falta. */
export function funnelStepTexts(
  steps: CompanyFunnel['steps'],
): { step: FunnelStep; name: string; text: string }[] {
  const furthest = steps.findLastIndex((s) => s.completedAt !== null)
  return steps.map(({ step, completedAt }, index) => ({
    step,
    name: FUNNEL_STEP_NAMES[step],
    text: completedAt !== null ? formatDate(completedAt) : index < furthest ? 'pulou' : 'ainda não',
  }))
}

/* ------------------------------------------------------------------ *
 * Periodo e lojas
 * ------------------------------------------------------------------ */

export function describePeriod({
  month,
  from,
  to,
  isPartial,
}: PlatformMetricsOutput['period']): string {
  const name = competenciaPorExtenso(month)
  return isPartial
    ? `Mês em andamento: ${name} só foi contado até ${formatDate(to)}. Os números são parciais e ainda vão mudar.`
    : `Mês fechado: de ${formatDate(from)} a ${formatDate(to)}.`
}

export const STORES_NAMES: Record<MetricStores, string> = {
  real: 'Lojas reais',
  test: 'Lojas de teste',
}

const storesIn = (count: number, stores: MetricStores): string =>
  quantos(
    count,
    stores === 'test' ? 'loja de teste' : 'loja real',
    stores === 'test' ? 'lojas de teste' : 'lojas reais',
  )

/** Quantas lojas entraram e quantas o filtro deixou de fora. */
export function describeStores(
  counts: PlatformMetricsOutput['storeCounts'],
  stores: MetricStores,
): string {
  const others = stores === 'real' ? 'test' : 'real'
  const included = `${storesIn(counts[stores], stores)} ${plural(counts[stores], 'entra', 'entram')} na conta.`
  const left = counts[others]
  if (left === 0) return `${included} Nenhuma ficou de fora.`
  const why = stores === 'real' ? 'de teste' : plural(left, 'real', 'reais')
  return `${included} ${quantos(left, 'loja')} ${plural(left, 'ficou', 'ficaram')} de fora por ${plural(left, 'ser', 'serem')} ${why}.`
}

export const markedText = (companyName: string, isTest: boolean): string =>
  isTest
    ? `${companyName} agora é loja de teste e saiu dos números das reais.`
    : `${companyName} agora é loja real e entrou nos números delas.`
