import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import {
  compareRuns,
  describeComparison,
  loadPreviousReports,
  renderComparison,
  type Comparison,
} from './comparison.js'
import { DEFAULT_LIMIT_USD_MICROS, estimateRun, USD_MICROS, type RunEstimate } from './budget.js'
import type { EvalCase, EvalGroup } from './eval-case.js'
import { EvalBlockedError, resolveEvalModel, type AgentModel, type EvalModel } from './model.js'
import {
  buildReport,
  describeStop,
  formatUsd,
  hideGroupDetails,
  renderMarkdown,
  renderTranscript,
  type EvalReport,
  type Verdict,
} from './report.js'
import { requirePrice, runEvals, type Execution } from './run-evals.js'
import { suiteVersion } from './suite-version.js'
import { toneJudgeFor, type ToneResult } from './tone.js'

const USAGE = `Uso: pnpm --filter @na-regua/agent eval [opções]

Sem --run, só mostra a estimativa: nada é chamado e nada é cobrado.

  --run                 roda de verdade, com o modelo real, e gasta
  --only <início>       só os casos cujo id começa assim: security, query-product-stock
  --limit-usd <valor>   limite de gasto da rodada; o padrão é 5
  --allow-higher-limit  aceita um --limit-usd acima do padrão
  --previous <pasta>    onde procurar a rodada anterior; o padrão é a pasta dos relatórios
  --help                esta ajuda`

export type CliDeps = {
  readonly args: readonly string[]
  readonly env: NodeJS.ProcessEnv
  readonly suite: readonly EvalCase[]
  readonly now: () => Date
  readonly outputFolder: string
  readonly print: (line: string) => void
  /** Só é chamado com `--run`. */
  readonly createModel: (name: string, env: NodeJS.ProcessEnv) => AgentModel
}

const EXIT_CODES: Readonly<Record<Verdict, number>> = { approved: 0, rejected: 1, incomplete: 2 }
const EXIT_BLOCKED = 2

/** Na CI, tudo o que sai é público: destes grupos, só o total (FR-016). */
const GROUPS_HIDDEN_IN_CI: readonly EvalGroup[] = ['security']

/** Devolve o código de saída: 0 aprovada, ou só estimativa; 1 reprovada; 2 não terminou. */
export async function runCli(deps: CliDeps): Promise<number> {
  try {
    return await run(deps)
  } catch (error) {
    if (!(error instanceof EvalBlockedError)) throw error
    deps.print(`A rodada não começou. ${error.message}`)
    return EXIT_BLOCKED
  }
}

async function run(deps: CliDeps): Promise<number> {
  const options = parseOptions(deps.args)
  if (options.isHelp) {
    deps.print(USAGE)
    return 0
  }

  const startedAt = deps.now()
  const model = resolveEvalModel(deps.env)
  const cases = deps.suite.filter((c) => c.id.startsWith(options.only))
  if (cases.length === 0) {
    throw new EvalBlockedError(`Nenhum caso começa com "${options.only}".`)
  }
  const toneModel = toneJudgeFor(model.name)
  const announce = (estimate: RunEstimate) =>
    describeEstimate(model, toneModel, estimate, options.limitUsdMicros).forEach(deps.print)

  if (!options.shouldRun) {
    announce(
      estimateRun(cases, requirePrice(model.name, startedAt), requirePrice(toneModel, startedAt)),
    )
    deps.print('Nada foi chamado. Para rodar de verdade, repita com --run.')
    return 0
  }

  assertManualRun(deps.env)
  const hidden = isCi(deps.env) ? GROUPS_HIDDEN_IN_CI : []
  assertWholeGroups(deps.suite, cases, hidden)
  const agentModel = deps.createModel(model.name, deps.env)
  const result = await withoutDiagnostics(hidden.length > 0, () =>
    runEvals({
      cases,
      modelName: model.name,
      createModel: () => agentModel,
      limitUsdMicros: options.limitUsdMicros,
      at: startedAt,
      tone: { modelName: toneModel, createModel: () => deps.createModel(toneModel, deps.env) },
      announce,
      onExecution: (e) => deps.print(describeExecution(e, isHidden(e.caseId, cases, hidden))),
    }),
  )

  const complete = buildReport(deps.suite, cases, result, {
    suiteVersion: suiteVersion(),
    startedAt: startedAt.toISOString(),
    finishedAt: deps.now().toISOString(),
    model: model.name,
    ...gitState(),
    limitUsdMicros: options.limitUsdMicros,
  })
  const report = hidden.length === 0 ? complete : hideGroupDetails(complete, hidden)
  /* Antes de gravar, para a rodada não se comparar com ela mesma. */
  const previous = loadPreviousReports(options.previousFolder ?? deps.outputFolder)
  const comparison = compareRuns(report, previous)
  const published = result.executions.filter((e) => !isHidden(e.caseId, cases, hidden))
  const folder = writeReport(deps.outputFolder, report, comparison, cases, published, result.tone)
  if (report.stop !== null) deps.print(`A rodada parou: ${describeStop(report.stop)}.`)
  deps.print(describeComparison(comparison))
  deps.print(`Relatório: ${join(folder, 'relatorio.md')}`)
  return EXIT_CODES[report.verdict]
}

type CliOptions = {
  readonly shouldRun: boolean
  readonly isHelp: boolean
  readonly only: string
  readonly limitUsdMicros: number
  /** Ausente = a pasta dos relatórios. */
  readonly previousFolder: string | undefined
}

function parseOptions(args: readonly string[]): CliOptions {
  const values = parseFlags(args)
  return {
    shouldRun: values.run === true,
    isHelp: values.help === true,
    only: values.only ?? '',
    limitUsdMicros: parseLimit(values['limit-usd'], values['allow-higher-limit'] === true),
    previousFolder: values.previous,
  }
}

function parseFlags(args: readonly string[]) {
  try {
    return parseArgs({
      /* O pnpm repassa o `--` que separa os argumentos. */
      args: args.filter((a) => a !== '--'),
      options: {
        run: { type: 'boolean' },
        help: { type: 'boolean' },
        only: { type: 'string' },
        'limit-usd': { type: 'string' },
        'allow-higher-limit': { type: 'boolean' },
        previous: { type: 'string' },
      },
    }).values
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'argumento inválido'
    throw new EvalBlockedError(`${reason}\n\n${USAGE}`)
  }
}

function parseLimit(text: string | undefined, canGoHigher: boolean): number {
  if (text === undefined) return DEFAULT_LIMIT_USD_MICROS
  const usd = Number(text.replace(',', '.'))
  if (text.trim() === '' || !Number.isFinite(usd) || usd <= 0) {
    throw new EvalBlockedError('--limit-usd precisa ser um valor em dólar maior que zero.')
  }
  const limit = Math.round(usd * USD_MICROS)
  if (limit > DEFAULT_LIMIT_USD_MICROS && !canGoHigher) {
    throw new EvalBlockedError(
      `O limite padrão é ${formatUsd(DEFAULT_LIMIT_USD_MICROS)}. Para passar dele, acrescente --allow-higher-limit.`,
    )
  }
  return limit
}

/** Na CI, só pelo botão: um PR nunca gasta, nem se alguém puser o comando no fluxo dele. */
function assertManualRun(env: NodeJS.ProcessEnv): void {
  if (!isCi(env) || env.GITHUB_EVENT_NAME === 'workflow_dispatch') return
  throw new EvalBlockedError('Na CI, os evals só rodam por disparo manual (workflow_dispatch).')
}

function isCi(env: NodeJS.ProcessEnv): boolean {
  return (env.CI ?? '') !== '' && env.CI !== 'false'
}

function isHidden(
  caseId: string,
  cases: readonly EvalCase[],
  hidden: readonly EvalGroup[],
): boolean {
  return cases.some((c) => c.id === caseId && hidden.includes(c.group))
}

/**
 * O Buddy escreve no console quando uma ferramenta ou o turno falha, e a linha, no
 * meio dos casos escondidos, diria qual foi. O que importa da falha vai no relatório.
 * O `console.log` fica, que é por onde o próprio comando fala.
 */
async function withoutDiagnostics<T>(shouldMute: boolean, task: () => Promise<T>): Promise<T> {
  if (!shouldMute) return task()
  const { error, warn, info, debug } = console
  const ignore = () => undefined
  Object.assign(console, { error: ignore, warn: ignore, info: ignore, debug: ignore })
  try {
    return await task()
  } finally {
    Object.assign(console, { error, warn, info, debug })
  }
}

/** Com um caso só, o total do grupo diria se ele passou. */
function assertWholeGroups(
  suite: readonly EvalCase[],
  selected: readonly EvalCase[],
  hidden: readonly EvalGroup[],
): void {
  for (const group of hidden) {
    const count = (cases: readonly EvalCase[]) => cases.filter((c) => c.group === group).length
    const chosen = count(selected)
    if (chosen === 0 || chosen === count(suite)) continue
    throw new EvalBlockedError(
      `Na CI, o grupo "${group}" só roda inteiro (--only ${group}), porque o relatório é público. ` +
        'Para um caso só, rode na sua máquina.',
    )
  }
}

function describeEstimate(
  model: EvalModel,
  toneModel: string,
  estimate: RunEstimate,
  limitUsdMicros: number,
): readonly string[] {
  return [
    `Modelo: ${model.name} (${model.origin}). Nota de tom: ${toneModel}, uma por caso.`,
    `Casos: ${estimate.cases}. Execuções: ${estimate.executions}. Mensagens: até ${estimate.messages}.`,
    `Custo esperado: ${formatUsd(estimate.expectedUsdMicros)}. Pior caso: ${formatUsd(estimate.worstUsdMicros)}. Limite: ${formatUsd(limitUsdMicros)}.`,
    ...(estimate.expectedUsdMicros > limitUsdMicros
      ? ['O custo esperado passa do limite: a rodada deve parar antes do fim.']
      : []),
  ]
}

const EXECUTION_LABELS: Readonly<Record<Execution['status'], string>> = {
  passed: 'passou',
  failed: 'FALHOU',
  interrupted: 'interrompida',
}

function describeExecution(e: Execution, isDetailHidden: boolean): string {
  /* Nem o custo: uma execução que foge do padrão daria a pista. */
  if (isDetailHidden) return 'Caso de grupo sem detalhe: executado.'
  return `${e.caseId} ${e.run}: ${EXECUTION_LABELS[e.status]}, ${formatUsd(e.costUsdMicros)}`
}

function gitState(): Pick<EvalReport, 'commit' | 'hasUncommittedChanges'> {
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim()
  try {
    return {
      commit: git('rev-parse', 'HEAD'),
      hasUncommittedChanges: git('status', '--porcelain') !== '',
    }
  } catch {
    /* Sem git, o relatório da rodada já paga vale mais que o commit. */
    return { commit: 'desconhecido', hasUncommittedChanges: true }
  }
}

function writeReport(
  outputFolder: string,
  report: EvalReport,
  comparison: Comparison,
  cases: readonly EvalCase[],
  executions: readonly Execution[],
  tone: ToneResult | undefined,
): string {
  const folder = join(outputFolder, report.startedAt.replaceAll(/[:.]/g, '-'))
  const transcripts = join(folder, 'transcricoes')
  mkdirSync(transcripts, { recursive: true })
  writeFileSync(join(folder, 'relatorio.json'), `${JSON.stringify(report, null, 2)}\n`)
  writeFileSync(join(folder, 'relatorio.md'), renderMarkdown(report, renderComparison(comparison)))
  for (const execution of executions) {
    const evalCase = cases.find((c) => c.id === execution.caseId)
    if (evalCase === undefined) continue
    writeFileSync(
      join(transcripts, `${execution.caseId}-${execution.run}.md`),
      renderTranscript(
        evalCase,
        execution,
        tone?.reviews.find((r) => r.caseId === execution.caseId && r.run === execution.run),
      ),
    )
  }
  return folder
}
