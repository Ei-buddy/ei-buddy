import { readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { z } from 'zod'
import { EVAL_GROUPS, type EvalGroup } from './eval-case.js'
import { formatUsd, REPORT_SCHEMA_VERSION, type EvalReport } from './report.js'

/**
 * Compara a rodada com a anterior do mesmo conjunto de casos — NR-431, FR-030.
 *
 * Só informa: não muda o veredito nem o código de saída, e não ter com o que
 * comparar não é erro.
 */

const GROUP_IDS = Object.keys(EVAL_GROUPS) as [EvalGroup, ...EvalGroup[]]

const tallyShape = {
  group: z.enum(GROUP_IDS),
  passed: z.number(),
  completed: z.number(),
  planned: z.number(),
  measurements: z.object({
    isCostComplete: z.boolean(),
    average: z.object({ costUsdMicros: z.number() }).nullable(),
  }),
}

/** Só o que a comparação lê: campo novo no relatório não invalida as rodadas antigas. */
const previousReportSchema = z.object({
  schemaVersion: z.literal(REPORT_SCHEMA_VERSION),
  suiteVersion: z.string(),
  startedAt: z.string(),
  model: z.string(),
  commit: z.string(),
  hiddenGroups: z.array(z.enum(GROUP_IDS)).default([]),
  groups: z.array(z.object({ ...tallyShape, cases: z.number() })),
  cases: z.array(z.object({ ...tallyShape, id: z.string() })),
})

/** Um `relatorio.json` lido do disco, ou o desta rodada. */
export type ComparableReport = z.infer<typeof previousReportSchema> | EvalReport

export type PreviousReports = {
  readonly reports: readonly ComparableReport[]
  /** Quantos arquivos foram ignorados por não dar para ler. */
  readonly unreadable: number
}

/** Todo `relatorio.json` abaixo da pasta: uma rodada local ou vários artefatos baixados. */
export function loadPreviousReports(folder: string): PreviousReports {
  const reports: ComparableReport[] = []
  let unreadable = 0
  for (const file of listFiles(folder)) {
    if (basename(file) !== 'relatorio.json') continue
    try {
      reports.push(previousReportSchema.parse(JSON.parse(readFileSync(join(folder, file), 'utf8'))))
    } catch {
      unreadable += 1
    }
  }
  return { reports, unreadable }
}

/** Pasta ausente é o normal da primeira rodada. */
function listFiles(folder: string): readonly string[] {
  try {
    return readdirSync(folder, { recursive: true, encoding: 'utf8' })
  } catch {
    return []
  }
}

export type Score = {
  readonly passed: number
  readonly completed: number
  /** Das execuções completas. */
  readonly costUsdMicros: number
  readonly isCostComplete: boolean
}

export type Pair = { readonly before: Score; readonly after: Score }

/** Um caso, ou o total de um grupo escondido do relatório público. */
type Unit = {
  readonly key: string
  readonly group: EvalGroup
  readonly caseId: string | null
  readonly cases: number
  readonly score: Score
}

export type Change = Pair & Pick<Unit, 'group' | 'caseId' | 'cases'>

export type Comparison = { readonly unreadable: number } & (
  | {
      readonly status: 'unavailable'
      readonly reason: 'no-previous' | 'other-suite' | 'nothing-in-common' | 'nothing-completed'
      readonly suiteVersion: string
      readonly otherSuites: readonly string[]
    }
  | {
      readonly status: 'compared'
      readonly previous: Pick<ComparableReport, 'startedAt' | 'model' | 'commit'>
      readonly model: string
      readonly suiteVersion: string
      readonly comparedCases: number
      readonly currentCases: number
      readonly total: Pair
      readonly groups: readonly (Pair & { readonly group: EvalGroup })[]
      readonly changes: readonly Change[]
    }
)

export function compareRuns(current: ComparableReport, previous: PreviousReports): Comparison {
  const { unreadable } = previous
  const { suiteVersion } = current
  const earlier = previous.reports
    .filter((r) => r.startedAt < current.startedAt)
    .toSorted((a, b) => b.startedAt.localeCompare(a.startedAt))
  const unavailable = (
    reason: Extract<Comparison, { status: 'unavailable' }>['reason'],
    otherSuites: readonly string[] = [],
  ): Comparison => ({ status: 'unavailable', reason, suiteVersion, otherSuites, unreadable })

  const currentCases = sumCases(unitsOf(current, hiddenIn(current)))
  if (currentCases === 0) return unavailable('nothing-completed')

  const sameSuite = earlier.filter((r) => r.suiteVersion === suiteVersion)
  if (sameSuite.length === 0) {
    const otherSuites = [...new Set(earlier.map((r) => r.suiteVersion))]
    return unavailable(otherSuites.length === 0 ? 'no-previous' : 'other-suite', otherSuites)
  }

  const candidates = sameSuite.map((report) => ({ report, matches: match(current, report) }))
  /* A mais recente que cubra ao menos a metade: conferir um caso só não esconde a rodada inteira. */
  const chosen =
    candidates.find((c) => sumCases(c.matches) * 2 >= currentCases) ??
    candidates.find((c) => c.matches.length > 0)
  if (chosen === undefined) return unavailable('nothing-in-common')

  const { report, matches } = chosen
  return {
    status: 'compared',
    previous: { startedAt: report.startedAt, model: report.model, commit: report.commit },
    model: current.model,
    suiteVersion,
    comparedCases: sumCases(matches),
    currentCases,
    total: addUp(matches),
    groups: GROUP_IDS.flatMap((group) => {
      const own = matches.filter((m) => m.group === group)
      return own.length === 0 ? [] : [{ group, ...addUp(own) }]
    }),
    changes: matches.filter((m) => rateChange(m) !== 0),
    unreadable,
  }
}

function hiddenIn(...reports: readonly ComparableReport[]): ReadonlySet<EvalGroup> {
  return new Set(reports.flatMap((r) => r.hiddenGroups))
}

/**
 * O que dá para comparar em uma rodada. Grupo escondido entra pelo total, e só
 * inteiro: pela metade, seriam casos diferentes de cada lado.
 */
function unitsOf(report: ComparableReport, hidden: ReadonlySet<EvalGroup>): readonly Unit[] {
  const fromCases = report.cases.flatMap((c): readonly Unit[] => {
    if (hidden.has(c.group)) return []
    const score = scoreOf(c)
    if (score === undefined) return []
    return [{ key: c.id, group: c.group, caseId: c.id, cases: 1, score }]
  })
  const fromGroups = report.groups.flatMap((g): readonly Unit[] => {
    const score = scoreOf(g)
    if (!hidden.has(g.group) || score === undefined) return []
    return [{ key: `group:${g.group}`, group: g.group, caseId: null, cases: g.cases, score }]
  })
  /* A conta de quantos casos rodaram inclui o grupo pela metade; o par, não. */
  return [...fromCases, ...fromGroups]
}

function scoreOf(tally: ComparableReport['cases'][number] | ComparableReport['groups'][number]) {
  const { passed, completed, measurements } = tally
  if (completed === 0 || measurements.average === null) return undefined
  return {
    passed,
    completed,
    costUsdMicros: measurements.average.costUsdMicros * completed,
    isCostComplete: measurements.isCostComplete,
  }
}

function match(current: ComparableReport, previous: ComparableReport) {
  const hidden = hiddenIn(current, previous)
  const isWhole = (unit: Unit, report: ComparableReport) =>
    unit.caseId !== null ||
    report.groups.some((g) => g.group === unit.group && g.completed === g.planned)
  const before = new Map(
    unitsOf(previous, hidden)
      .filter((u) => isWhole(u, previous))
      .map((u) => [u.key, u.score]),
  )
  return unitsOf(current, hidden).flatMap((unit) => {
    const score = before.get(unit.key)
    if (score === undefined || !isWhole(unit, current)) return []
    const { group, caseId, cases } = unit
    return [{ group, caseId, cases, before: score, after: unit.score }]
  })
}

function sumCases(units: readonly { readonly cases: number }[]): number {
  return units.reduce((sum, u) => sum + u.cases, 0)
}

function addUp(pairs: readonly Pair[]): Pair {
  const add = (scores: readonly Score[]): Score => ({
    passed: scores.reduce((sum, s) => sum + s.passed, 0),
    completed: scores.reduce((sum, s) => sum + s.completed, 0),
    costUsdMicros: scores.reduce((sum, s) => sum + s.costUsdMicros, 0),
    isCostComplete: scores.every((s) => s.isCostComplete),
  })
  return { before: add(pairs.map((p) => p.before)), after: add(pairs.map((p) => p.after)) }
}

/** Negativo = piorou. Em inteiros, para 2 de 3 e 4 de 6 darem empate. */
function rateChange({ before, after }: Pair): number {
  return Math.sign(after.passed * before.completed - before.passed * after.completed)
}

const UNAVAILABLE: Readonly<
  Record<Extract<Comparison, { status: 'unavailable' }>['reason'], string>
> = {
  'no-previous': 'Não há rodada anterior para comparar.',
  'other-suite': 'As rodadas anteriores são de outro conjunto de casos',
  'nothing-in-common': 'A rodada anterior do mesmo conjunto não tem nenhum caso em comum com esta.',
  'nothing-completed': 'Esta rodada não terminou nenhum caso, então não há o que comparar.',
}

/** Uma linha, para o terminal. */
export function describeComparison(comparison: Comparison): string {
  if (comparison.status === 'unavailable') return describeUnavailable(comparison)
  const { worse, better, equal } = splitByRate(comparison)
  return `Rodada anterior: piorou em ${worse.length}, melhorou em ${better.length}, igual em ${equal}.`
}

function describeUnavailable(comparison: Extract<Comparison, { status: 'unavailable' }>): string {
  const { reason, suiteVersion, otherSuites } = comparison
  if (reason !== 'other-suite') return UNAVAILABLE[reason]
  return (
    `${UNAVAILABLE[reason]} (${otherSuites.join(', ')}), e o desta é ${suiteVersion}. ` +
    'Um caso ou a loja de teste mudou: a comparação volta na próxima rodada.'
  )
}

function splitByRate(comparison: Extract<Comparison, { status: 'compared' }>) {
  const { changes, comparedCases } = comparison
  return {
    worse: changes.filter((c) => rateChange(c) < 0),
    better: changes.filter((c) => rateChange(c) > 0),
    equal: comparedCases - sumCases(changes),
  }
}

export function renderComparison(comparison: Comparison): readonly string[] {
  const unreadable =
    comparison.unreadable === 0
      ? []
      : [`${comparison.unreadable} relatório(s) anterior(es) não puderam ser lidos.`, '']
  return ['## Comparação com a rodada anterior', '', ...renderBody(comparison), ...unreadable]
}

function renderBody(comparison: Comparison): readonly string[] {
  if (comparison.status === 'unavailable') return [describeUnavailable(comparison), '']

  const { previous, model, total, groups, comparedCases, currentCases } = comparison
  const { worse, better, equal } = splitByRate(comparison)
  return [
    `Rodada anterior: ${previous.startedAt}, modelo ${previous.model}, commit ${previous.commit}.`,
    `Mesmo conjunto de casos (${comparison.suiteVersion}). Comparados: ${comparedCases} de ${currentCases} casos desta rodada.`,
    ...(previous.model === model ? [] : ['', `**O modelo mudou: ${previous.model} → ${model}.**`]),
    '',
    `- Acerto: ${formatRate(total.before)} → ${formatRate(total.after)} (${formatCount(total.before)} → ${formatCount(total.after)})`,
    `- Custo médio por execução: ${formatCosts(total)}`,
    '',
    '| Grupo | Acerto antes | Acerto agora | Custo por execução antes | Custo por execução agora |',
    '| --- | --- | --- | --- | --- |',
    ...groups.map((g) => {
      const { before, after, change } = costsOf(g)
      return `| ${EVAL_GROUPS[g.group].label} | ${formatRate(g.before)} | ${formatRate(g.after)} | ${before} | ${after}${change} |`
    }),
    '',
    '### Piorou',
    '',
    ...renderChanges(worse),
    '### Melhorou',
    '',
    ...renderChanges(better),
    `Iguais: ${equal} casos.`,
    '',
  ]
}

function renderChanges(changes: readonly Change[]): readonly string[] {
  if (changes.length === 0) return ['Nada.', '']
  return [
    ...changes.map((c) => {
      const name =
        c.caseId === null ? `${EVAL_GROUPS[c.group].label} (total do grupo)` : `\`${c.caseId}\``
      return `- ${name}: ${formatCount(c.before)} → ${formatCount(c.after)}; custo ${formatCosts(c)}`
    }),
    '',
  ]
}

function formatCount({ passed, completed }: Score): string {
  return `${passed} de ${completed}`
}

function formatRate({ passed, completed }: Score): string {
  return `${((passed / completed) * 100).toFixed(1).replace('.', ',')}%`
}

function formatCosts(pair: Pair): string {
  const { before, after, change } = costsOf(pair)
  return `${before} → ${after}${change}`
}

/** Média por execução. Com consumo desconhecido é um piso, e porcentagem sobre piso engana. */
function costsOf({ before, after }: Pair) {
  const average = (s: Score) => s.costUsdMicros / s.completed
  const format = (s: Score) =>
    `${s.isCostComplete ? '' : 'pelo menos '}${formatUsd(Math.round(average(s)))}`
  const isExact = before.isCostComplete && after.isCostComplete && average(before) > 0
  const percent = isExact ? Math.round((average(after) / average(before) - 1) * 100) : null
  const change = percent === null ? '' : ` (${percent > 0 ? '+' : ''}${percent}%)`
  return { before: format(before), after: format(after), change }
}
