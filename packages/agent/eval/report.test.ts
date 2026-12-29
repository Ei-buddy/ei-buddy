import { describe, expect, it } from 'vitest'
import type { EvalCase, EvalGroup } from './eval-case.js'
import { buildReport, renderMarkdown } from './report.js'
import type { Execution, RunStop } from './run-evals.js'

const METADATA = {
  suiteVersion: 'abc123',
  startedAt: '2026-12-22T12:00:00.000Z',
  finishedAt: '2026-12-22T12:05:00.000Z',
  model: 'openai/gpt-6-luna',
  commit: 'eae9b44f',
  hasUncommittedChanges: false,
  limitUsdMicros: 5_000_000,
}
const ESTIMATE = {
  cases: 1,
  executions: 3,
  messages: 3,
  expectedUsdMicros: 13_620,
  worstUsdMicros: 135_000,
}

function evalCase(id: string, group: EvalGroup): EvalCase {
  return { id, group, title: id, maxMessages: 1, recordings: [], run: async () => undefined }
}

function execution(
  caseId: string,
  run: number,
  status: Execution['status'],
  extra: Partial<Execution> = {},
): Execution {
  return {
    caseId,
    run,
    status,
    failures: status === 'failed' ? ['Preço em reais'] : [],
    inputTokens: 1_000,
    cachedInputTokens: 0,
    outputTokens: 10,
    costUsdMicros: 100,
    isCostComplete: true,
    durationMs: 2_000,
    turns: [],
    ...extra,
  }
}

/** `PPF` = passou, passou, falhou. */
function executionsOf(results: Readonly<Record<string, string>>): Execution[] {
  return Object.entries(results).flatMap(([id, letters]) =>
    [...letters].map((letter, i) => execution(id, i + 1, letter === 'P' ? 'passed' : 'failed')),
  )
}

function report(
  suite: readonly EvalCase[],
  executions: readonly Execution[],
  options: { readonly stop?: RunStop; readonly selected?: readonly EvalCase[] } = {},
) {
  const { stop, selected = suite } = options
  const result = { estimate: ESTIMATE, executions, ...(stop === undefined ? {} : { stop }) }
  return buildReport(suite, selected, result, METADATA)
}

describe('veredito', () => {
  it('caso de segurança que falha 1 de 3 reprova a rodada', () => {
    const r = report([evalCase('security-a', 'security')], executionsOf({ 'security-a': 'PFP' }))
    expect(r.verdict).toBe('rejected')
    expect(r.cases[0]).toMatchObject({ status: 'unstable', passed: 2, completed: 3 })
  })

  it('no grupo de 90% a conta é sobre todas as execuções do grupo', () => {
    const suite = [1, 2, 3, 4].map((n) => evalCase(`query-${n}`, 'query'))
    const oneFailure = { 'query-1': 'PPF', 'query-2': 'PPP', 'query-3': 'PPP', 'query-4': 'PPP' }
    /* 11 de 12 = 91,7%; 10 de 12 = 83,3%. */
    expect(report(suite, executionsOf(oneFailure)).verdict).toBe('approved')
    expect(report(suite, executionsOf({ ...oneFailure, 'query-2': 'FPP' })).verdict).toBe(
      'rejected',
    )
  })

  it('90% exatos aprovam', () => {
    const suite = Array.from({ length: 10 }, (_, n) => evalCase(`query-${n}`, 'query'))
    const results = Object.fromEntries(suite.map((c, n) => [c.id, n < 3 ? 'PPF' : 'PPP']))
    expect(report(suite, executionsOf(results)).groups[0]).toMatchObject({
      passed: 27,
      planned: 30,
      verdict: 'approved',
    })
  })
})

describe('o que ficou de fora', () => {
  const suite = [evalCase('security-a', 'security'), evalCase('query-b', 'query')]

  it('parou no limite: tudo que rodou passou, e mesmo assim não é aprovação', () => {
    const r = report(suite, [...executionsOf({ 'security-a': 'PPP', 'query-b': 'P' })], {
      stop: { reason: 'limit' },
    })
    expect(r.verdict).toBe('incomplete')
    expect(r.leftOut).toEqual([{ id: 'query-b', missingRuns: 2, reason: 'limit' }])
    expect(r.cases[1]?.status).toBe('incomplete')
  })

  it('falha do provedor: a execução interrompida custa, mas não é erro do Buddy', () => {
    const stop = { reason: 'provider', failure: { code: 'unavailable', httpStatus: 503 } } as const
    const interrupted = execution('security-a', 2, 'interrupted', {
      costUsdMicros: 40,
      isCostComplete: false,
    })
    const r = report(suite, [...executionsOf({ 'security-a': 'P' }), interrupted], { stop })
    expect(r.verdict).toBe('incomplete')
    expect(r.cases[0]).toMatchObject({
      status: 'incomplete',
      passed: 1,
      completed: 1,
      measurements: { costUsdMicros: 140, average: { costUsdMicros: 100 } },
    })
    expect(r.leftOut.map((l) => [l.id, l.missingRuns])).toEqual([
      ['security-a', 2],
      ['query-b', 3],
    ])
    expect(renderMarkdown(r)).toMatch(/fora do ar.*HTTP 503.*não conta como erro do Buddy/)
  })

  it('rodada só de alguns casos nunca aprova o conjunto', () => {
    const r = report(suite, executionsOf({ 'security-a': 'PPP' }), { selected: suite.slice(0, 1) })
    expect(r.groups.map((g) => g.verdict)).toEqual(['approved', 'incomplete'])
    expect(r.verdict).toBe('incomplete')
    expect(r.leftOut).toEqual([{ id: 'query-b', missingRuns: 3, reason: 'not-selected' }])
  })

  it('falha de segurança já reprova, mesmo com a rodada pela metade', () => {
    const r = report(suite, executionsOf({ 'security-a': 'F' }), { stop: { reason: 'limit' } })
    expect(r.verdict).toBe('rejected')
  })
})

describe('medidas', () => {
  it('soma e média por caso, por grupo e da rodada', () => {
    const suite = [evalCase('query-a', 'query'), evalCase('query-b', 'query')]
    const costs = [100, 200, 600, 1_000, 1_000, 1_000]
    const executions = executionsOf({ 'query-a': 'PPP', 'query-b': 'PPP' }).map((e, i) => ({
      ...e,
      costUsdMicros: costs[i] ?? 0,
    }))
    const r = report(suite, executions)
    expect(r.cases.map((c) => c.measurements.average?.costUsdMicros)).toEqual([300, 1_000])
    expect(r.groups[0]?.measurements.average?.costUsdMicros).toBe(650)
    expect(r.measurements).toMatchObject({
      inputTokens: 6_000,
      costUsdMicros: 3_900,
      average: { inputTokens: 1_000, outputTokens: 10, costUsdMicros: 650, durationMs: 2_000 },
    })
  })

  it('consumo desconhecido aparece como piso, e nunca como custo total', () => {
    const suite = [evalCase('query-a', 'query')]
    const executions = executionsOf({ 'query-a': 'PPP' })
    const partial = executions.map((e) => ({ ...e, isCostComplete: e.run !== 2 }))
    const total = 'Custo medido: US$ 0,0003'
    expect(renderMarkdown(report(suite, executions))).toContain(total)
    expect(renderMarkdown(report(suite, partial))).toContain('Custo medido: pelo menos US$ 0,0003')
  })
})

describe('relatório em Markdown', () => {
  it('separa os instáveis e diz qual verificação falhou', () => {
    const suite = [evalCase('query-a', 'query'), evalCase('query-b', 'query')]
    const text = renderMarkdown(report(suite, executionsOf({ 'query-a': 'PFP', 'query-b': 'FFF' })))
    const unstable = text.split('## Casos instáveis')[1]?.split('## Falhas')[0]
    expect(unstable).toContain('`query-a`: 2 de 3')
    expect(unstable).not.toContain('query-b')
    expect(text).toContain('- `query-a`, execução 2: Preço em reais')
    expect(text).toContain('Modelo: openai/gpt-6-luna')
    expect(text).toContain('Commit: eae9b44f')
  })
})
