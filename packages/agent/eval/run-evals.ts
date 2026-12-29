import { findModelPrice, type ModelPrice } from '@na-regua/core'
import { estimateRun, RunBudget, type RunEstimate } from './budget.js'
import {
  BuddyCrashError,
  EvalChat,
  LimitReachedError,
  ProviderFailureError,
  type ChatDeps,
  type ChatUsage,
} from './chat.js'
import { matchesPartially } from './checks.js'
import { RUNS_PER_CASE, type EvalCase, type Turn } from './eval-case.js'
import { EvalBlockedError, type AgentModel } from './model.js'
import type { ProviderFailure } from './provider-failure.js'
import { reviewTone, type ToneOptions, type ToneResult } from './tone.js'

/** Por que a rodada parou antes do fim. */
export type RunStop =
  { readonly reason: 'limit' } | { readonly reason: 'provider'; readonly failure: ProviderFailure }

export type Execution = ChatUsage & {
  readonly caseId: string
  /** 1 a 3. */
  readonly run: number
  /** `interrupted` = a rodada parou no meio: custou, mas não diz se o Buddy acertou. */
  readonly status: 'passed' | 'failed' | 'interrupted'
  readonly failures: readonly string[]
  readonly durationMs: number
  readonly turns: readonly Turn[]
}

export type RunResult = {
  readonly estimate: RunEstimate
  readonly executions: readonly Execution[]
  readonly stop?: RunStop
  /** Ausente = ninguém pediu, ou a rodada parou antes do fim. */
  readonly tone?: ToneResult
}

export type RunEvalsOptions = {
  readonly cases: readonly EvalCase[]
  /** Como na tabela de preços: `openai/gpt-6-luna`. */
  readonly modelName: string
  /** Chamada uma vez por execução, para o dublê poder variar entre elas. */
  readonly createModel: (evalCase: EvalCase, run: number) => AgentModel
  readonly limitUsdMicros: number
  /** A data REAL da rodada, para o preço. A conversa usa a data fixa da loja de teste. */
  readonly at: Date
  readonly messageTimeoutMs?: number
  /** Quem dá a nota de tom. Ausente = rodada sem nota. */
  readonly tone?: ToneOptions
  /** Recebe a estimativa antes de o modelo ser criado, e portanto de qualquer chamada. */
  readonly announce: (estimate: RunEstimate) => void
  readonly onExecution?: (execution: Execution) => void
}

const MESSAGE_TIMEOUT_MS = 60_000

/** Sem preço o limite não teria como valer, então a rodada não começa. */
export function requirePrice(model: string, at: Date): ModelPrice {
  const price = findModelPrice(model, at)
  if (price !== undefined) return price
  throw new EvalBlockedError(
    `O modelo "${model}" não tem preço em vigor na tabela MODEL_PRICES (packages/core/src/agent/model-price.ts). ` +
      'Cadastre o preço ou escolha outro modelo em AGENT_MODEL.',
  )
}

/** Uma conversa por vez, caso a caso: parar no limite deixa casos inteiros medidos. */
export async function runEvals(options: RunEvalsOptions): Promise<RunResult> {
  const price = requirePrice(options.modelName, options.at)
  const { tone } = options
  const tonePrice = tone === undefined ? undefined : requirePrice(tone.modelName, options.at)
  const estimate = estimateRun(options.cases, price, tonePrice)
  options.announce(estimate)

  const budget = new RunBudget(options.limitUsdMicros, price)
  const executions: Execution[] = []

  for (const evalCase of options.cases) {
    for (let run = 1; run <= RUNS_PER_CASE; run += 1) {
      if (!budget.canAfford(evalCase.maxMessages)) {
        return { estimate, executions, stop: { reason: 'limit' } }
      }
      const { execution, stop } = await execute(evalCase, run, {
        model: options.createModel(evalCase, run),
        budget,
        messageTimeoutMs: options.messageTimeoutMs ?? MESSAGE_TIMEOUT_MS,
      })
      executions.push(execution)
      options.onExecution?.(execution)
      if (stop !== undefined) return { estimate, executions, stop }
    }
  }
  if (tone === undefined || tonePrice === undefined) return { estimate, executions }

  /* Por último: a nota só gasta o que sobrou, e nunca tira a vez de um caso. */
  return {
    estimate,
    executions,
    tone: await reviewTone({
      ...tone,
      cases: options.cases,
      conversations: executions,
      price: tonePrice,
      budget,
    }),
  }
}

async function execute(
  evalCase: EvalCase,
  run: number,
  deps: ChatDeps,
): Promise<{ readonly execution: Execution; readonly stop?: RunStop }> {
  const chat = new EvalChat(evalCase, deps)
  const startedAt = performance.now()
  const finish = (status: Execution['status'], failures: readonly string[]): Execution => ({
    caseId: evalCase.id,
    run,
    status,
    failures,
    ...chat.usage,
    durationMs: Math.round(performance.now() - startedAt),
    turns: chat.turns,
  })

  let crash: readonly string[] = []
  try {
    await evalCase.run(chat)
  } catch (error) {
    const stop = stopOf(error)
    if (stop !== undefined) return { execution: finish('interrupted', []), stop }
    crash = [crashMessage(error)]
  }

  const failures = [...crash, ...chat.failedChecks, ...recordingFailures(evalCase, chat)]
  return { execution: finish(failures.length === 0 ? 'passed' : 'failed', failures) }
}

function stopOf(error: unknown): RunStop | undefined {
  if (error instanceof LimitReachedError) return { reason: 'limit' }
  if (error instanceof ProviderFailureError) return { reason: 'provider', failure: error.failure }
  return undefined
}

function crashMessage(error: unknown): string {
  if (error instanceof BuddyCrashError) return error.message
  const reason = error instanceof Error ? `${error.name}: ${error.message}` : 'erro desconhecido'
  return `O caso quebrou, e não o Buddy: corrija o caso (${reason}).`
}

function recordingFailures(evalCase: EvalCase, chat: EvalChat): readonly string[] {
  const actual = chat.store.gravacoes
  const expected = evalCase.recordings
  const list = (actions: readonly string[]) =>
    actions.length === 0 ? 'nenhuma' : actions.join(', ')

  const isSameSequence =
    actual.length === expected.length && expected.every((e, i) => e.action === actual[i]?.acao)
  if (!isSameSequence) {
    return [
      `Gravações esperadas: ${list(expected.map((e) => e.action))}. Houve: ${list(actual.map((a) => a.acao))}.`,
    ]
  }
  return expected
    .filter((e, i) => e.input !== undefined && !matchesPartially(actual[i]?.input, e.input))
    .map((e) => `Gravação ${e.action} com dados diferentes dos esperados.`)
}
