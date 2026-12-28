import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { extname, join, relative } from 'node:path'
import type {
  FullConfig,
  FullResult,
  Reporter,
  Suite,
  TestCase,
  TestError,
  TestResult,
} from '@playwright/test/reporter'
import { FINDING_MARK } from './accessibility'
import { ANNOTATION, plainText } from './campaign'
import { CONSOLE_MARK } from './console'
import type { ConditionId, JourneyId, ScreenId } from './matrix'
import {
  isRoundApproved,
  renderReport,
  routesWithoutCheck,
  type CaseResult,
  type Evidence,
  type Outcome,
  type Round,
} from './report'
import { readTriage, triageLink } from './triage'

type Options = {
  outputDir: string
  journeys: JourneyId[]
  screens: ScreenId[]
  routes?: string[]
  partial: boolean
}

const EVIDENCE_LABEL: Record<string, string> = {
  video: 'gravação',
  screenshot: 'captura',
  trace: 'passo a passo',
}

const MESSAGE_LIMIT = 300
const ROOT = join(__dirname, '..')

/** Barra normal tambem no Windows: o caminho vira link no relatorio. */
const slashed = (path: string): string => path.replaceAll('\\', '/')

const shortMessage = (error: TestError): string => {
  const text = plainText(error.message ?? error.value ?? 'Falha sem mensagem').trim()
  const isOneFinding = text.includes(FINDING_MARK) || text.includes(CONSOLE_MARK)
  if (isOneFinding) return text.split('\n')[0] ?? text
  return text.length > MESSAGE_LIMIT ? `${text.slice(0, MESSAGE_LIMIT)}...` : text
}

const noted = (result: TestResult, type: string): string[] =>
  result.annotations.filter((a) => a.type === type).map((a) => a.description ?? '')

/** `test.fail()` direto nao cita registro nenhum, e por isso conta como erro novo. */
const isAcceptable = (result: TestResult): boolean =>
  result.status === 'passed' || noted(result, ANNOTATION.confirmed).length > 0

function outcomeOf(results: TestResult[]): Outcome {
  const last = results.at(-1)
  if (last === undefined || last.status === 'interrupted') return 'not-run'
  if (last.status === 'skipped') {
    return last.annotations.some((a) => a.type === 'skip' && a.description)
      ? 'not-applicable'
      : 'not-run'
  }
  if (!isAcceptable(last)) return 'new'
  if (!results.every(isAcceptable)) return 'unstable'
  if (noted(last, ANNOTATION.confirmed).length > 0) return 'known'
  return noted(last, ANNOTATION.fixed).length > 0 ? 'fixed' : 'passed'
}

/** Aviso no resumo do GitHub. O texto e escapado para nao virar outro comando. */
function annotate(level: 'error' | 'warning', message: string): void {
  if (process.env.GITHUB_ACTIONS !== 'true') return
  const escaped = message.replace(/%/gu, '%25').replace(/\r/gu, '%0D').replace(/\n/gu, '%0A')
  console.log(`::${level} title=Campanha de QA::${escaped}`)
}

export default class CampaignReporter implements Reporter {
  private suite: Suite | undefined
  private readonly problems: string[] = []
  private readonly startedAt = new Date()

  constructor(private readonly options: Options) {}

  onBegin(_config: FullConfig, suite: Suite): void {
    this.suite = suite
  }

  onError(error: TestError): void {
    this.problems.push(shortMessage(error))
  }

  async onEnd(result: FullResult): Promise<{ status: FullResult['status'] }> {
    const { outputDir, journeys, screens, routes, partial } = this.options
    rmSync(outputDir, { recursive: true, force: true })
    mkdirSync(outputDir, { recursive: true })

    const cases = (this.suite?.allTests() ?? []).map((test, i) => this.caseOf(test, i))
    const cited = new Set(cases.flatMap((c) => [...c.known, ...c.fixed, ...c.unseen]))
    const round: Round = {
      startedAt: this.startedAt.toISOString(),
      ...(process.env.GITHUB_SHA ? { commit: process.env.GITHUB_SHA } : {}),
      journeys,
      screens,
      ...(routes === undefined ? {} : { routes }),
      partial,
      cases,
      problems: this.problems,
      triage: Object.fromEntries([...cited].map((id) => [id, readTriage(id)])),
    }

    const markdown = renderReport(round, {
      evidence: (path) => path,
      triage: (id) => triageLink(id, outputDir),
    })
    writeFileSync(join(outputDir, 'round.json'), JSON.stringify(round, null, 2))
    writeFileSync(join(outputDir, 'report.md'), markdown)

    for (const route of routesWithoutCheck(round)) {
      annotate('warning', `Tela sem verificação: ${route}`)
    }
    for (const c of cases) {
      const place = `${c.title} (${c.screen}), ${c.location}`
      if (c.outcome === 'new') annotate('error', `Erro novo: ${place}`)
      if (c.fixed.length > 0) {
        annotate('warning', `${c.fixed.join(', ')} parou de acontecer: tire a marca. ${place}`)
      }
    }
    console.log(`\n${markdown}\nRelatório: ${slashed(join(outputDir, 'report.md'))}`)

    const isCutShort = result.status === 'interrupted' || result.status === 'timedout'
    if (isCutShort) return { status: result.status }
    return { status: isRoundApproved(round) ? 'passed' : 'failed' }
  }

  /** A saida fica por conta deste relatorio. */
  printsToStdio(): boolean {
    return false
  }

  private caseOf(test: TestCase, index: number): CaseResult {
    const outcome = outcomeOf(test.results)
    const last = test.results.at(-1)
    /* No instavel, a prova e da tentativa que falhou, e nao da que passou. */
    const failed = test.results.findLast((r) => !isAcceptable(r)) ?? last
    const declared = test.annotations.find((a) => a.type === ANNOTATION.cell)?.description
    const [journey, condition] = (declared?.split('/') ?? []) as [JourneyId?, ConditionId?]
    const route = test.annotations.find((a) => a.type === ANNOTATION.route)?.description
    const hasFailed = outcome === 'new' || outcome === 'unstable' || outcome === 'known'
    const reason = last?.annotations.find((a) => a.type === 'skip')?.description
    const errors = hasFailed ? (failed?.errors ?? []).map(shortMessage) : []
    if (outcome === 'new' && test.expectedStatus === 'failed') {
      errors.unshift('Falha esperada sem registro: cite o TRI-xxx em `known`.')
    }

    return {
      title: test.title,
      location: `${slashed(relative(ROOT, test.location.file))}:${test.location.line}`,
      ...(journey !== undefined && condition !== undefined ? { cell: { journey, condition } } : {}),
      ...(route === undefined ? {} : { route }),
      screen: test.parent.project()?.name as ScreenId,
      outcome,
      known: last === undefined ? [] : noted(last, ANNOTATION.confirmed),
      fixed: last === undefined ? [] : noted(last, ANNOTATION.fixed),
      unseen: last === undefined ? [] : noted(last, ANNOTATION.unseen),
      ...(reason === undefined ? {} : { reason }),
      errors,
      evidence: hasFailed && failed !== undefined ? this.keepEvidence(failed, index) : [],
      seconds: (last?.duration ?? 0) / 1000,
    }
  }

  /** Copia so a prova das falhas: o artefato publico nao leva o resto. */
  private keepEvidence(result: TestResult, index: number): Evidence[] {
    const kept: Evidence[] = []
    for (const { name, path } of result.attachments) {
      const label = EVIDENCE_LABEL[name]
      if (label === undefined || path === undefined || !existsSync(path)) continue
      const folder = `evidence/${String(index + 1).padStart(3, '0')}`
      const target = `${folder}/${name}-${kept.length + 1}${extname(path)}`
      mkdirSync(join(this.options.outputDir, folder), { recursive: true })
      copyFileSync(path, join(this.options.outputDir, target))
      kept.push({ label, path: target })
    }
    return kept
  }
}
