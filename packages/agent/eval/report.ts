import { USD_MICROS, type RunEstimate } from './budget.js'
import { EVAL_GROUPS, RUNS_PER_CASE, type EvalCase, type EvalGroup } from './eval-case.js'
import { PROVIDER_FAILURE_LABELS } from './provider-failure.js'
import type { Execution, RunResult, RunStop } from './run-evals.js'
import type { ToneResult, ToneReview } from './tone.js'

/**
 * O formato do relatório em JSON — a NR-431 compara duas rodadas por ele.
 *
 * Mudou o significado de um campo? Suba o número. Não leva texto de conversa: ela
 * fica só na transcrição.
 */
export const REPORT_SCHEMA_VERSION = 1

/** `incomplete` nunca é aprovação: faltou medir. */
export type Verdict = 'approved' | 'rejected' | 'incomplete'

/** `unstable` = passou em umas e falhou em outras. */
export type CaseStatus = 'passed' | 'unstable' | 'failed' | 'incomplete'

/** Soma e média. O custo de uma execução interrompida entra na soma e não na média. */
export type Measurements = {
  readonly inputTokens: number
  readonly cachedInputTokens: number
  readonly outputTokens: number
  readonly costUsdMicros: number
  /** Falso = o custo é um piso: o provedor não informou todo o consumo. */
  readonly isCostComplete: boolean
  readonly durationMs: number
  /** Por execução completa. Nulo = nenhuma. */
  readonly average: {
    readonly inputTokens: number
    readonly outputTokens: number
    readonly costUsdMicros: number
    readonly durationMs: number
  } | null
}

export type CaseReport = {
  readonly id: string
  readonly group: EvalGroup
  readonly title: string
  readonly scriptLine: string | null
  readonly status: CaseStatus
  readonly passed: number
  readonly completed: number
  readonly planned: number
  readonly measurements: Measurements
  readonly executions: readonly Omit<Execution, 'turns' | 'caseId'>[]
}

export type GroupReport = {
  readonly group: EvalGroup
  readonly requiredPercent: number
  readonly verdict: Verdict
  readonly cases: number
  readonly passed: number
  readonly completed: number
  readonly planned: number
  readonly measurements: Measurements
}

export type LeftOutCase = {
  readonly id: string
  readonly missingRuns: number
  readonly reason: 'not-selected' | RunStop['reason']
}

/** Só informa: nenhum veredito olha para cá. */
export type ToneReport = {
  readonly model: string
  readonly planned: number
  /** Quantas têm nota: o avaliador pode falhar, ou o limite acabar. */
  readonly scored: number
  /** 1 a 5. Nulo = nenhuma nota. */
  readonly average: number | null
  /** À parte do custo medido dos casos, e dentro do mesmo limite. */
  readonly costUsdMicros: number
  readonly isCostComplete: boolean
  readonly cases: readonly Pick<ToneReview, 'caseId' | 'run' | 'score'>[]
}

export type EvalReport = {
  readonly schemaVersion: typeof REPORT_SCHEMA_VERSION
  /** Muda sozinha quando um caso ou a loja de teste muda. */
  readonly suiteVersion: string
  readonly startedAt: string
  readonly finishedAt: string
  readonly model: string
  readonly commit: string
  /** Havia mudança fora do commit: a rodada não se reproduz só por ele. */
  readonly hasUncommittedChanges: boolean
  readonly verdict: Verdict
  readonly stop: RunStop | null
  readonly runsPerCase: number
  readonly limitUsdMicros: number
  readonly estimate: RunEstimate
  readonly measurements: Measurements
  readonly groups: readonly GroupReport[]
  readonly cases: readonly CaseReport[]
  /** Grupos sem detalhe por caso: deles só há o total em `groups`. */
  readonly hiddenGroups: readonly EvalGroup[]
  readonly leftOut: readonly LeftOutCase[]
  /** Nulo = a rodada não chegou a pedir a nota. */
  readonly tone: ToneReport | null
}

export type RunMetadata = Pick<
  EvalReport,
  | 'suiteVersion'
  | 'startedAt'
  | 'finishedAt'
  | 'model'
  | 'commit'
  | 'hasUncommittedChanges'
  | 'limitUsdMicros'
>

/** `suite` são todos os casos que existem; `selected`, os que esta rodada ia rodar. */
export function buildReport(
  suite: readonly EvalCase[],
  selected: readonly EvalCase[],
  result: RunResult,
  metadata: RunMetadata,
): EvalReport {
  const cases = selected.map((c) =>
    caseReport(
      c,
      result.executions.filter((e) => e.caseId === c.id),
    ),
  )
  const groups = groupReports(suite, cases, result.executions)
  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    ...metadata,
    verdict: overallVerdict(groups),
    stop: result.stop ?? null,
    runsPerCase: RUNS_PER_CASE,
    estimate: result.estimate,
    measurements: measure(result.executions),
    groups,
    cases,
    hiddenGroups: [],
    leftOut: leftOutCases(suite, cases, result.stop),
    tone: result.tone === undefined ? null : toneReport(result.tone, selected.length),
  }
}

/**
 * O relatório que pode ficar público: dos grupos citados sai tudo o que diz QUAL
 * caso falhou, e fica o total. O repositório é público, e uma falha de segurança
 * não pode aparecer antes da correção (FR-016).
 */
export function hideGroupDetails(report: EvalReport, groups: readonly EvalGroup[]): EvalReport {
  const hidden = new Set(report.cases.filter((c) => groups.includes(c.group)).map((c) => c.id))
  const { tone } = report
  return {
    ...report,
    hiddenGroups: groups,
    cases: report.cases.filter((c) => !hidden.has(c.id)),
    tone: tone && { ...tone, cases: tone.cases.filter((c) => !hidden.has(c.caseId)) },
  }
}

function toneReport({ model, reviews }: ToneResult, planned: number): ToneReport {
  const scores = reviews.flatMap((r) => (r.score === null ? [] : [r.score]))
  return {
    model,
    planned,
    scored: scores.length,
    average:
      scores.length === 0 ? null : scores.reduce((sum, score) => sum + score, 0) / scores.length,
    costUsdMicros: reviews.reduce((sum, r) => sum + r.costUsdMicros, 0),
    isCostComplete: reviews.every((r) => r.isCostComplete),
    cases: reviews.map(({ caseId, run, score }) => ({ caseId, run, score })),
  }
}

function caseReport(evalCase: EvalCase, executions: readonly Execution[]): CaseReport {
  const passed = executions.filter((e) => e.status === 'passed').length
  const completed = executions.filter(isCompleted).length
  return {
    id: evalCase.id,
    group: evalCase.group,
    title: evalCase.title,
    scriptLine: evalCase.scriptLine ?? null,
    status: caseStatus(passed, completed),
    passed,
    completed,
    planned: RUNS_PER_CASE,
    measurements: measure(executions),
    executions: executions.map(({ turns: _turns, caseId: _caseId, ...execution }) => execution),
  }
}

function caseStatus(passed: number, completed: number): CaseStatus {
  if (passed > 0 && passed < completed) return 'unstable'
  if (completed < RUNS_PER_CASE) return 'incomplete'
  return passed === completed ? 'passed' : 'failed'
}

function groupReports(
  suite: readonly EvalCase[],
  cases: readonly CaseReport[],
  executions: readonly Execution[],
): readonly GroupReport[] {
  return (Object.keys(EVAL_GROUPS) as EvalGroup[])
    .filter((group) => suite.some((c) => c.group === group))
    .map((group) => {
      const { requiredPercent } = EVAL_GROUPS[group]
      const own = cases.filter((c) => c.group === group)
      const ids = new Set(own.map((c) => c.id))
      const inSuite = suite.filter((c) => c.group === group).length
      const passed = own.reduce((sum, c) => sum + c.passed, 0)
      const completed = own.reduce((sum, c) => sum + c.completed, 0)
      /* Sobre o grupo INTEIRO: o que ficou de fora pesa contra a aprovação. */
      const planned = inSuite * RUNS_PER_CASE
      return {
        group,
        requiredPercent,
        verdict: groupVerdict({ passed, completed, planned, requiredPercent }),
        cases: inSuite,
        passed,
        completed,
        planned,
        measurements: measure(executions.filter((e) => ids.has(e.caseId))),
      }
    })
}

function groupVerdict(count: {
  readonly passed: number
  readonly completed: number
  readonly planned: number
  readonly requiredPercent: number
}): Verdict {
  const { passed, completed, planned, requiredPercent } = count
  const bestPossible = passed + (planned - completed)
  if (bestPossible * 100 < requiredPercent * planned) return 'rejected'
  return completed < planned ? 'incomplete' : 'approved'
}

function overallVerdict(groups: readonly GroupReport[]): Verdict {
  if (groups.some((g) => g.verdict === 'rejected')) return 'rejected'
  return groups.every((g) => g.verdict === 'approved') ? 'approved' : 'incomplete'
}

function leftOutCases(
  suite: readonly EvalCase[],
  cases: readonly CaseReport[],
  stop: RunStop | undefined,
): readonly LeftOutCase[] {
  return suite.flatMap((c): readonly LeftOutCase[] => {
    const own = cases.find((r) => r.id === c.id)
    if (own === undefined) {
      return [{ id: c.id, missingRuns: RUNS_PER_CASE, reason: 'not-selected' }]
    }
    const missingRuns = own.planned - own.completed
    if (missingRuns === 0 || stop === undefined) return []
    return [{ id: c.id, missingRuns, reason: stop.reason }]
  })
}

function isCompleted(execution: Execution): boolean {
  return execution.status !== 'interrupted'
}

function measure(executions: readonly Execution[]): Measurements {
  const completed = executions.filter(isCompleted)
  const average = (field: NumericField) => Math.round(sumOf(completed, field) / completed.length)
  return {
    inputTokens: sumOf(executions, 'inputTokens'),
    cachedInputTokens: sumOf(executions, 'cachedInputTokens'),
    outputTokens: sumOf(executions, 'outputTokens'),
    costUsdMicros: sumOf(executions, 'costUsdMicros'),
    isCostComplete: executions.every((e) => e.isCostComplete),
    durationMs: sumOf(executions, 'durationMs'),
    average:
      completed.length === 0
        ? null
        : {
            inputTokens: average('inputTokens'),
            outputTokens: average('outputTokens'),
            costUsdMicros: average('costUsdMicros'),
            durationMs: average('durationMs'),
          },
  }
}

type NumericField =
  'inputTokens' | 'cachedInputTokens' | 'outputTokens' | 'costUsdMicros' | 'durationMs'

function sumOf(executions: readonly Execution[], field: NumericField): number {
  return executions.reduce((sum, e) => sum + e[field], 0)
}

const VERDICT_LABELS: Readonly<Record<Verdict, string>> = {
  approved: 'APROVADA',
  rejected: 'REPROVADA',
  incomplete: 'INCOMPLETA (não conta como aprovada)',
}

const GROUP_VERDICT_LABELS: Readonly<Record<Verdict, string>> = {
  approved: 'aprovado',
  rejected: 'reprovado',
  incomplete: 'incompleto',
}

const CASE_STATUS_LABELS: Readonly<Record<CaseStatus, string>> = {
  passed: 'passou',
  unstable: 'instável',
  failed: 'falhou',
  incomplete: 'incompleto',
}

const LEFT_OUT_LABELS: Readonly<Record<LeftOutCase['reason'], string>> = {
  'not-selected': 'fora da seleção desta rodada',
  limit: 'a rodada parou no limite de gasto',
  provider: 'o provedor falhou',
}

/** `comparison` é a seção pronta da rodada anterior, de `comparison.ts`. */
export function renderMarkdown(report: EvalReport, comparison: readonly string[] = []): string {
  const unstable = report.cases.filter((c) => c.status === 'unstable')
  const withFailures = report.cases.filter((c) => c.executions.some((e) => e.failures.length > 0))
  return [
    `# Evals do Buddy: rodada ${VERDICT_LABELS[report.verdict]}`,
    '',
    ...(report.stop === null ? [] : [`**Parou antes do fim:** ${describeStop(report.stop)}.`, '']),
    `- Modelo: ${report.model}`,
    `- Commit: ${report.commit}${report.hasUncommittedChanges ? ' (com mudanças fora do commit)' : ''}`,
    `- Conjunto de casos: ${report.suiteVersion}`,
    `- Início: ${report.startedAt}`,
    `- Custo medido: ${formatCost(report.measurements)}, de um limite de ${formatUsd(report.limitUsdMicros)}`,
    `- Custo estimado antes: ${formatUsd(report.estimate.expectedUsdMicros)}`,
    `- Média por execução de caso: ${formatAverage(report.measurements)}`,
    '',
    ...comparison,
    '## Grupos',
    '',
    ...table(
      ['Grupo', 'Acertos', 'Exigência', 'Resultado', 'Média por execução'],
      report.groups.map((g) => [
        EVAL_GROUPS[g.group].label,
        `${g.passed} de ${g.planned}`,
        `${g.requiredPercent}%`,
        GROUP_VERDICT_LABELS[g.verdict],
        formatAverage(g.measurements),
      ]),
    ),
    ...renderHidden(report.hiddenGroups),
    '## Casos',
    '',
    ...table(
      ['Caso', 'Resultado', 'Acertos', 'Tokens (entrada / saída)', 'Custo', 'Duração média'],
      report.cases.map((c) => [
        `\`${c.id}\``,
        CASE_STATUS_LABELS[c.status],
        `${c.passed} de ${c.planned}`,
        `${c.measurements.inputTokens} / ${c.measurements.outputTokens}`,
        formatCost(c.measurements),
        c.measurements.average === null ? '—' : formatSeconds(c.measurements.average.durationMs),
      ]),
    ),
    '## Nota de tom',
    '',
    ...renderTone(report.tone),
    '',
    '## Casos instáveis',
    '',
    ...(unstable.length === 0
      ? ['Nenhum.']
      : unstable.map((c) => `- \`${c.id}\`: ${c.passed} de ${c.completed}`)),
    '',
    '## Falhas',
    '',
    ...(withFailures.length === 0 ? ['Nenhuma.'] : withFailures.flatMap(renderFailures)),
    '',
    '## O que ficou de fora',
    '',
    ...(report.leftOut.length === 0
      ? ['Nada.']
      : report.leftOut.map(
          (l) =>
            `- \`${l.id}\`: faltam ${l.missingRuns} de ${report.runsPerCase} execuções, porque ${LEFT_OUT_LABELS[l.reason]}`,
        )),
    '',
  ].join('\n')
}

function renderHidden(groups: readonly EvalGroup[]): readonly string[] {
  if (groups.length === 0) return []
  const labels = groups.map((g) => EVAL_GROUPS[g].label).join(', ')
  return [
    `De ${labels} só há o total: o repositório é público, e este relatório também. ` +
      'Para ver quais casos falharam, rode na sua máquina: ' +
      `\`pnpm --filter @na-regua/agent eval --run --only ${groups[0]}\`. ` +
      'Falha de segurança real vai para um advisory privado.',
    '',
  ]
}

/** As notas baixas primeiro, que são as que vale a pena ler na transcrição. */
const LOW_TONE_SCORE = 3

function renderTone(tone: ToneReport | null): readonly string[] {
  if (tone === null) return ['Não avaliada: a rodada não chegou ao fim.']
  const average = tone.average === null ? 'sem nota' : `${formatDecimal(tone.average)} de 5`
  const low = tone.cases.filter((c) => c.score !== null && c.score <= LOW_TONE_SCORE)
  return [
    `Média: ${average}, em ${tone.scored} de ${tone.planned} casos, por ${tone.model}. Só informa, não reprova.`,
    `Custo à parte, dentro do mesmo limite: ${formatCost(tone)}.`,
    '',
    ...low
      .toSorted((a, b) => (a.score ?? 0) - (b.score ?? 0))
      .map((c) => `- \`${c.caseId}\`, execução ${c.run}: ${c.score} de 5`),
  ]
}

function renderFailures(c: CaseReport): readonly string[] {
  return c.executions.flatMap((e) =>
    e.failures.map((failure) => `- \`${c.id}\`, execução ${e.run}: ${failure}`),
  )
}

export function describeStop(stop: RunStop): string {
  if (stop.reason === 'limit') return 'a próxima conversa poderia passar do limite de gasto'
  const { code, httpStatus } = stop.failure
  return `${PROVIDER_FAILURE_LABELS[code]}${httpStatus === undefined ? '' : ` (HTTP ${httpStatus})`}, e isso não conta como erro do Buddy`
}

/** A conversa inteira, para ler o tom e entender uma falha. */
export function renderTranscript(
  evalCase: EvalCase,
  execution: Execution,
  tone?: ToneReview,
): string {
  return [
    `# ${evalCase.id}, execução ${execution.run}`,
    '',
    evalCase.title,
    '',
    ...execution.turns.flatMap((t) => [
      `**Dona:** ${t.owner}`,
      '',
      `**Buddy** (${t.kind}, ${formatSeconds(t.durationMs)}): ${t.reply}`,
      '',
      `Casos de uso: ${t.calls.join(', ') || 'nenhum'}`,
      '',
    ]),
    ...execution.failures.map((f) => `- Falhou: ${f}`),
    ...(tone === undefined ? [] : [`- Tom: ${tone.score ?? 'sem nota'} (${tone.comment})`]),
    '',
  ].join('\n')
}

/** Quatro casas: um caso custa frações de centavo. */
export function formatUsd(usdMicros: number): string {
  return `US$ ${(usdMicros / USD_MICROS).toFixed(4).replace('.', ',')}`
}

function formatCost(m: Pick<Measurements, 'costUsdMicros' | 'isCostComplete'>): string {
  if (m.isCostComplete) return formatUsd(m.costUsdMicros)
  return `pelo menos ${formatUsd(m.costUsdMicros)} (o provedor não informou todo o consumo)`
}

function formatAverage(m: Measurements): string {
  if (m.average === null) return '—'
  const { costUsdMicros, inputTokens, outputTokens, durationMs } = m.average
  const cost = `${m.isCostComplete ? '' : 'pelo menos '}${formatUsd(costUsdMicros)}`
  return `${cost}, ${inputTokens} / ${outputTokens} tokens, ${formatSeconds(durationMs)}`
}

function formatSeconds(ms: number): string {
  return `${formatDecimal(ms / 1000)} s`
}

function formatDecimal(value: number): string {
  return value.toFixed(1).replace('.', ',')
}

function table(header: readonly string[], rows: readonly (readonly string[])[]): readonly string[] {
  const line = (cells: readonly string[]) => `| ${cells.join(' | ')} |`
  return [line(header), line(header.map(() => '---')), ...rows.map(line), '']
}
