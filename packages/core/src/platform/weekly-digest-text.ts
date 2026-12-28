import { ROTULO_DA_FILA, type AiUsage, type FunnelStep } from '@na-regua/contracts'
import type { NoData, WeekIncidents, WeekResponseTimes } from '../ports/weekly-digest.js'
import type { DigestWeek } from './digest-week.js'
import type { UsageDigest } from './usage-digest.js'

/**
 * O texto do resumo de segunda-feira, para ler no celular — FR-012, FR-013.
 *
 * O que exige acao vem primeiro. "Sem dado" tem um bloco so dele: uma fonte fora
 * do ar nao pode parecer uma semana tranquila. Loja aparece pelo id interno; nome,
 * pessoa e valor de venda nao chegam a este arquivo.
 */

export type DigestOrigin = {
  /** Como se le: `produção`. */
  readonly environment: string
  readonly links: {
    readonly metrics: string
    readonly queues: string
    /** Ausente com o Sentry desligado. */
    readonly newErrors?: string
  }
}

export type WeeklyDigestContent = {
  readonly week: DigestWeek
  readonly incidents: WeekIncidents | NoData
  readonly responseTimes: WeekResponseTimes | NoData
  readonly usage: ({ readonly status: 'ok' } & UsageDigest) | NoData
}

/** O Discord corta em 2.000. A folga e para o aviso do envio de teste. */
const MAX_LENGTH = 1_900
/** Quantos itens cada lista mostra: o maior que couber no limite. */
const LIST_SIZES = [5, 3, 1, 0] as const

/** Abaixo disto, uma resposta lenta sozinha ja e o p95. */
const MIN_RESPONSES = 20
/** Um reinicio nao perde hora nenhuma; faltar mais que isto e parada de verdade. */
const TOLERATED_UNWATCHED_HOURS = 8
/** So ha medida quando ha uso. Menos de um dia somado e pouco para uma semana. */
const MIN_MEASURED_HOURS = 24
const HOUR_MS = 60 * 60_000

/** Completa "falta ...". */
const STEP_NAMES: Readonly<Record<FunnelStep, string>> = {
  account_created: 'criar a conta',
  company_data_completed: 'completar os dados da empresa',
  first_product: 'o primeiro produto',
  first_sale: 'a primeira venda',
  second_week_sale: 'a venda na segunda semana',
}

const BUDDY_ANSWER_NAMES: Readonly<Record<string, string>> = {
  answer: 'Buddy, resposta',
  proposal: 'Buddy, proposta',
}

const REASONS: Readonly<Record<NoData['reason'], string>> = {
  unavailable: 'a fonte não respondeu',
  empty: 'nada foi medido nessa semana',
}

const formatDay = (day: string): string => day.split('-').reverse().join('/')
const formatNumber = (value: number): string => value.toLocaleString('pt-BR')
const counted = (n: number, one: string, many: string): string =>
  `${formatNumber(n)} ${n === 1 ? one : many}`

function formatDuration(ms: number): string {
  return ms < 1_000 ? `${ms} ms` : `${formatNumber(ms / 1_000)} s`
}

const CENT_IN_MICROS = 10_000

function formatUsd(micros: number): string {
  if (micros > 0 && micros < CENT_IN_MICROS) return 'menos de US$ 0,01'
  const usd = (micros / 1_000_000).toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
  return `US$ ${usd}`
}

type Sections = {
  /** Cada item: a manchete e as linhas dela. */
  readonly action: (readonly string[])[]
  readonly noData: string[]
  readonly quiet: string[]
}

function listed<T>(items: readonly T[], size: number, line: (item: T) => string): string[] {
  const hidden = items.length - size
  const shown = items.slice(0, size).map((item) => `- ${line(item)}`)
  if (hidden <= 0) return shown
  return size === 0 ? [] : [...shown, `- e mais ${formatNumber(hidden)}`]
}

const queueName = (queue: string): string =>
  Object.hasOwn(ROTULO_DA_FILA, queue)
    ? ROTULO_DA_FILA[queue as keyof typeof ROTULO_DA_FILA]
    : queue

function addIncidents(
  sections: Sections,
  { incidents, week }: WeeklyDigestContent,
  { links }: DigestOrigin,
  listSize: number,
): void {
  const { action, noData, quiet } = sections
  if (incidents.status === 'no_data') {
    noData.push(`Jobs descartados e erros novos: ${REASONS[incidents.reason]}`)
    return
  }
  const { discardedJobs, newErrors, watchedHours } = incidents
  const weekHours = (week.interval.to.getTime() - week.interval.from.getTime()) / HOUR_MS
  if (watchedHours < weekHours - TOLERATED_UNWATCHED_HOURS) {
    noData.push(
      `Jobs descartados e erros novos: contados só em ${watchedHours} das ${weekHours} horas da semana`,
    )
  }

  const discarded = discardedJobs.reduce((total, { count }) => total + count, 0)
  if (discarded === 0) quiet.push('Jobs descartados: nenhum')
  if (discarded > 0) {
    action.push([
      `**${counted(discarded, 'job descartado', 'jobs descartados')}**: não vão tentar de novo sozinhos`,
      ...listed(
        discardedJobs,
        listSize,
        ({ queue, count }) => `${queueName(queue)} (${formatNumber(count)})`,
      ),
      `Filas: <${links.queues}>`,
    ])
  }

  if (newErrors === 0) quiet.push('Erros novos: nenhum')
  if (newErrors > 0) {
    action.push([
      `**${counted(newErrors, 'erro novo', 'erros novos')}** na semana`,
      links.newErrors === undefined
        ? 'O Sentry está desligado: procure no log da api e do worker'
        : `Sentry: <${links.newErrors}>`,
    ])
  }
}

function addResponseTimes(
  { action, noData, quiet }: Sections,
  { responseTimes }: WeeklyDigestContent,
  listSize: number,
): void {
  if (responseTimes.status === 'no_data') {
    noData.push(`Tempo de resposta: ${REASONS[responseTimes.reason]}`)
    return
  }
  const { measuredHours, times } = responseTimes
  if (measuredHours < MIN_MEASURED_HOURS) {
    noData.push(`Tempo de resposta: houve medida só em ${counted(measuredHours, 'hora', 'horas')}`)
  }

  const over = times.flatMap(({ kind, name, count, p95Ms, target }) =>
    target === undefined || p95Ms <= target.p95Ms
      ? []
      : [{ kind, name, count, p95Ms, targetMs: target.p95Ms }],
  )
  const slow = over
    .filter(({ count }) => count >= MIN_RESPONSES)
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
  const rare = over.length - slow.length

  if (slow.length === 0) quiet.push('Tempo acima da meta: nenhum')
  if (slow.length > 0) {
    action.push([
      `**${counted(slow.length, 'tempo acima da meta', 'tempos acima da meta')}** (95% das respostas)`,
      ...listed(slow, listSize, ({ kind, name, count, p95Ms, targetMs }) => {
        const label = kind === 'buddy' ? (BUDDY_ANSWER_NAMES[name] ?? name) : `\`${name}\``
        const reached = Number.isFinite(p95Ms) ? `até ${formatDuration(p95Ms)}` : 'mais de 1 minuto'
        return `${label}: ${reached}, meta ${formatDuration(targetMs)} (${formatNumber(count)} respostas)`
      }),
    ])
  }
  if (rare > 0) {
    quiet.push(
      `Acima da meta com menos de ${MIN_RESPONSES} respostas, pouco para concluir: ${formatNumber(rare)}`,
    )
  }
}

function addStalledCompanies(
  { action, noData, quiet }: Sections,
  { usage }: WeeklyDigestContent,
  minDaysStalled: number,
  listSize: number,
): void {
  if (usage.status === 'no_data') {
    noData.push(`Lojas paradas e custo de IA: ${REASONS[usage.reason]}`)
    return
  }
  const { stalledCompanies } = usage
  if (stalledCompanies.length === 0) {
    quiet.push(`Lojas paradas há ${minDaysStalled} dias ou mais: nenhuma`)
    return
  }
  action.push([
    `**${counted(stalledCompanies.length, 'loja parada', 'lojas paradas')}** há ${minDaysStalled} dias ou mais`,
    ...listed(
      stalledCompanies,
      listSize,
      ({ companyId, step, daysStalled }) =>
        `\`${companyId}\`: falta ${STEP_NAMES[step]}, há ${counted(daysStalled, 'dia', 'dias')}`,
    ),
  ])
}

function aiCost({ costUsdMicros, turns, unpricedTurns }: AiUsage): string {
  const answers = counted(turns, 'resposta', 'respostas')
  if (turns === 0) return 'nenhuma resposta do Buddy na semana'
  if (costUsdMicros === null) return `sem preço cadastrado para ${answers}`
  if (unpricedTurns === 0) return `${formatUsd(costUsdMicros)} em ${answers}`
  return `pelo menos ${formatUsd(costUsdMicros)} em ${answers}. O total é maior: ${formatNumber(unpricedTurns)} sem preço cadastrado`
}

function aiCostLines({ usage }: WeeklyDigestContent, listSize: number): readonly string[] {
  if (usage.status === 'no_data') return []
  const costliest = usage.aiUsageByCompany
    .flatMap(({ companyId, usage: { costUsdMicros } }) =>
      costUsdMicros === null || costUsdMicros === 0 ? [] : [{ companyId, costUsdMicros }],
    )
    .sort((a, b) => b.costUsdMicros - a.costUsdMicros)
  return [
    `**Custo de IA**: ${aiCost(usage.aiUsage)}`,
    ...listed(
      costliest,
      listSize,
      ({ companyId, costUsdMicros }) => `\`${companyId}\`: ${formatUsd(costUsdMicros)}`,
    ),
  ]
}

function render(
  content: WeeklyDigestContent,
  origin: DigestOrigin,
  minDaysStalled: number,
  listSize: number,
): string {
  const sections: Sections = { action: [], noData: [], quiet: [] }
  addIncidents(sections, content, origin, listSize)
  addResponseTimes(sections, content, listSize)
  addStalledCompanies(sections, content, minDaysStalled, listSize)
  const { action, noData, quiet } = sections

  const nothingToDo =
    noData.length === 0
      ? '**Nada pede ação.**'
      : '**Nada pede ação no que deu para conferir.** Falta o que está em "Sem dado".'
  const blocks: readonly (readonly string[])[] = [
    [
      `**Resumo da semana** (${origin.environment})`,
      `De ${formatDay(content.week.monday)} a ${formatDay(content.week.sunday)}`,
    ],
    ...(action.length === 0 ? [[nothingToDo]] : [['__Pede ação__'], ...action]),
    noData.length === 0
      ? []
      : ['__Sem dado__ (não quer dizer zero)', ...noData.map((line) => `- ${line}`)],
    quiet.length === 0 ? [] : ['__Para saber__', ...quiet.map((line) => `- ${line}`)],
    aiCostLines(content, Math.min(listSize, 3)),
    [`Métricas: <${origin.links.metrics}>`],
  ]
  return blocks
    .filter((lines) => lines.length > 0)
    .map((lines) => lines.join('\n'))
    .join('\n\n')
}

export function weeklyDigestText(
  content: WeeklyDigestContent,
  origin: DigestOrigin,
  minDaysStalled: number,
): string {
  const versions = LIST_SIZES.map((size) => render(content, origin, minDaysStalled, size))
  return versions.find((text) => text.length <= MAX_LENGTH) ?? versions.at(-1) ?? ''
}
