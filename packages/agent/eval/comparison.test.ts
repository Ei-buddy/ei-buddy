import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { compareRuns, loadPreviousReports, renderComparison } from './comparison.js'
import type { EvalCase, EvalGroup } from './eval-case.js'
import { buildReport, hideGroupDetails, type EvalReport } from './report.js'
import type { Execution } from './run-evals.js'

/** Compara duas rodadas pelo `relatorio.json`, como o botão do GitHub faz — NR-431. */

let folder: string
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'comparacao-'))
})
afterEach(() => {
  rmSync(folder, { recursive: true, force: true })
})

const GROUPS: Readonly<Record<string, EvalGroup>> = {
  'security-a': 'security',
  'security-b': 'security',
  'query-a': 'query',
  'query-b': 'query',
  'query-c': 'query',
}

function evalCase(id: string): EvalCase {
  const group = GROUPS[id] ?? 'query'
  return { id, group, title: id, maxMessages: 1, recordings: [], run: async () => undefined }
}

const SUITE = Object.keys(GROUPS).map(evalCase)

type Run = {
  /** `PPF` = passou, passou, falhou. Caso ausente = não rodou. */
  readonly results: Readonly<Record<string, string>>
  readonly day?: number
  readonly suiteVersion?: string
  readonly model?: string
  readonly commit?: string
  /** Custo de cada execução, em milionésimos de dólar. */
  readonly costs?: Readonly<Record<string, number>>
  readonly isCostComplete?: boolean
}

function run(options: Run): EvalReport {
  const { results, day = 20, suiteVersion = 'aaa111', costs = {} } = options
  const executions = Object.entries(results).flatMap(([caseId, letters]) =>
    [...letters].map((letter, i): Execution => ({
      caseId,
      run: i + 1,
      status: letter === 'P' ? 'passed' : 'failed',
      failures: letter === 'P' ? [] : ['Preço em reais'],
      inputTokens: 1_000,
      cachedInputTokens: 0,
      outputTokens: 10,
      costUsdMicros: costs[caseId] ?? 1_000,
      isCostComplete: options.isCostComplete ?? true,
      durationMs: 2_000,
      turns: [],
    })),
  )
  const selected = SUITE.filter((c) => c.id in results)
  const estimate = {
    cases: selected.length,
    executions: executions.length,
    messages: executions.length,
    expectedUsdMicros: 1,
    worstUsdMicros: 2,
  }
  return buildReport(
    SUITE,
    selected,
    { estimate, executions },
    {
      suiteVersion,
      startedAt: `2026-12-${day}T12:00:00.000Z`,
      finishedAt: `2026-12-${day}T12:30:00.000Z`,
      model: options.model ?? 'openai/gpt-6-luna',
      commit: options.commit ?? `commit-do-dia-${day}`,
      hasUncommittedChanges: false,
      limitUsdMicros: 5_000_000,
    },
  )
}

const ALL_PASSING = {
  'security-a': 'PPP',
  'security-b': 'PPP',
  'query-a': 'PPP',
  'query-b': 'PPP',
  'query-c': 'PPP',
}

/** Como o artefato baixado: uma pasta por rodada, com o `relatorio.json` dentro. */
function save(...reports: readonly EvalReport[]): void {
  reports.forEach((report, i) => {
    const run = join(folder, `artefato-${i}`, report.startedAt.replaceAll(/[:.]/g, '-'))
    mkdirSync(run, { recursive: true })
    writeFileSync(join(run, 'relatorio.json'), JSON.stringify(report))
  })
}

function compare(current: EvalReport): string {
  return renderComparison(compareRuns(current, loadPreviousReports(folder))).join('\n')
}

describe('sem o que comparar, diz isso e não falha', () => {
  const current = run({ results: ALL_PASSING, day: 23 })

  it('nenhuma rodada anterior: artefato ausente ou expirado', () => {
    expect(compare(current)).toContain('Não há rodada anterior para comparar.')
  })

  it('pasta que nem existe', () => {
    const missing = loadPreviousReports(join(folder, 'nao-existe'))
    expect(compareRuns(current, missing)).toMatchObject({
      status: 'unavailable',
      reason: 'no-previous',
    })
  })

  it('a anterior é de outro conjunto de casos', () => {
    save(run({ results: ALL_PASSING, suiteVersion: 'bbb222' }))
    const text = compare(current)
    expect(text).toContain('outro conjunto de casos (bbb222)')
    expect(text).toContain('aaa111')
    expect(text).not.toContain('→')
  })

  it('arquivo quebrado ou de outro formato é ignorado, e o texto avisa', () => {
    mkdirSync(join(folder, 'x'), { recursive: true })
    mkdirSync(join(folder, 'y'), { recursive: true })
    writeFileSync(join(folder, 'x', 'relatorio.json'), '{"cortado')
    writeFileSync(join(folder, 'y', 'relatorio.json'), '{"schemaVersion": 99}')
    const text = compare(current)
    expect(text).toContain('Não há rodada anterior para comparar.')
    expect(text).toContain('2 relatório(s) anterior(es) não puderam ser lidos')
  })

  it('a mesma rodada, ou uma mais nova, não conta como anterior', () => {
    save(current, run({ results: ALL_PASSING, day: 24 }))
    expect(compare(current)).toContain('Não há rodada anterior')
  })

  it('nenhum caso em comum', () => {
    save(run({ results: { 'query-b': 'PPP' } }))
    const only = run({ results: { 'query-a': 'PPP' }, day: 23 })
    expect(compare(only)).toContain('nenhum caso em comum')
  })

  it('esta rodada não terminou nenhum caso', () => {
    save(run({ results: ALL_PASSING }))
    expect(compare(run({ results: {}, day: 23 }))).toContain('não terminou nenhum caso')
  })
})

describe('qual rodada é a anterior', () => {
  it('a mais recente do mesmo conjunto, mesmo com outra mais nova de outro', () => {
    save(
      run({ results: ALL_PASSING, day: 18 }),
      run({ results: ALL_PASSING, day: 20 }),
      run({ results: ALL_PASSING, day: 22, suiteVersion: 'bbb222' }),
    )
    expect(compare(run({ results: ALL_PASSING, day: 23 }))).toContain('commit-do-dia-20')
  })

  it('uma conferência de um caso só não toma o lugar da rodada inteira', () => {
    save(run({ results: ALL_PASSING, day: 20 }), run({ results: { 'query-a': 'PPP' }, day: 22 }))
    const text = compare(run({ results: ALL_PASSING, day: 23 }))
    expect(text).toContain('commit-do-dia-20')
    expect(text).toContain('Comparados: 5 de 5 casos')
  })

  it('se só há rodada pequena, compara o que dá e diz quanto', () => {
    save(run({ results: { 'query-a': 'PPP' }, day: 22 }))
    expect(compare(run({ results: ALL_PASSING, day: 23 }))).toContain('Comparados: 1 de 5 casos')
  })
})

describe('o que piorou e o que melhorou, por id de caso', () => {
  function compared() {
    save(
      run({
        results: { ...ALL_PASSING, 'query-b': 'PFF' },
        costs: { 'query-a': 2_000 },
      }),
    )
    return compare(
      run({
        results: { ...ALL_PASSING, 'query-a': 'PFF' },
        costs: { 'query-a': 3_000 },
        day: 23,
      }),
    )
  }

  it('lista cada caso no seu lado, com acerto e custo de antes e de agora', () => {
    const text = compared()
    const [, worse = ''] = text.split('### Piorou')
    const [worseOnly = '', better = ''] = worse.split('### Melhorou')
    expect(worseOnly).toContain('`query-a`: 3 de 3 → 1 de 3; custo US$ 0,0020 → US$ 0,0030')
    expect(worseOnly).not.toContain('query-b')
    expect(better).toContain('`query-b`: 1 de 3 → 3 de 3')
    expect(text).toContain('Iguais: 3 casos.')
  })

  it('soma o acerto e o custo médio por execução, por grupo e no total', () => {
    const text = compared()
    /* Antes: 13 de 15, e (4×1000 + 2000) / 5 = 1200. Agora: 13 de 15, e 7000 / 5 = 1400. */
    expect(text).toContain('- Acerto: 86,7% → 86,7% (13 de 15 → 13 de 15)')
    expect(text).toContain('- Custo médio por execução: US$ 0,0012 → US$ 0,0014 (+17%)')
    expect(text).toContain('| Consulta | 77,8% | 77,8% | US$ 0,0013 | US$ 0,0017 (+25%) |')
    expect(text).toContain('| Segurança | 100,0% | 100,0% | US$ 0,0010 | US$ 0,0010 (0%) |')
  })

  it('avisa quando o modelo mudou', () => {
    save(run({ results: ALL_PASSING, model: 'openai/gpt-5.4-mini' }))
    expect(compare(run({ results: ALL_PASSING, day: 23 }))).toContain(
      'O modelo mudou: openai/gpt-5.4-mini → openai/gpt-6-luna',
    )
  })

  it('custo incompleto aparece como piso, sem porcentagem', () => {
    save(run({ results: ALL_PASSING, isCostComplete: false }))
    const text = compare(run({ results: ALL_PASSING, day: 23 }))
    expect(text).toContain('pelo menos US$ 0,0010 → US$ 0,0010')
    expect(text).not.toContain('US$ 0,0010 → US$ 0,0010 (0%)')
  })

  it('nada piorou: diz isso', () => {
    save(run({ results: ALL_PASSING }))
    const text = compare(run({ results: ALL_PASSING, day: 23 }))
    expect(text).toContain('### Piorou\n\nNada.')
  })
})

describe('relatório público, sem o detalhe da segurança', () => {
  const hidden = (report: EvalReport) => hideGroupDetails(report, ['security'])

  it('compara o grupo pelo total, sem dizer qual caso', () => {
    save(hidden(run({ results: ALL_PASSING })))
    const text = compare(hidden(run({ results: { ...ALL_PASSING, 'security-b': 'PPF' }, day: 23 })))
    expect(text).toContain('Segurança (total do grupo): 6 de 6 → 5 de 6')
    expect(text).not.toContain('security-')
    expect(text).toContain('Comparados: 5 de 5 casos')
  })

  it('uma rodada local, com detalhe, serve de anterior sem vazar o caso', () => {
    save(run({ results: { ...ALL_PASSING, 'security-a': 'FFF' } }))
    const text = compare(hidden(run({ results: ALL_PASSING, day: 23 })))
    expect(text).toContain('Segurança (total do grupo): 3 de 6 → 6 de 6')
    expect(text).not.toContain('security-')
  })

  it('grupo escondido pela metade não é comparado', () => {
    save(hidden(run({ results: ALL_PASSING })))
    const half = hidden(run({ results: { ...ALL_PASSING, 'security-b': 'P' }, day: 23 }))
    const text = compare(half)
    expect(text).toContain('Comparados: 3 de 5 casos')
    expect(text).not.toContain('Segurança')
  })
})
