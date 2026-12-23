import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { expect, test } from '@playwright/test'
import type { CaseResult, Round } from '../report'

/**
 * A campanha de verdade sobre testes encenados: um Playwright roda por dentro, com o
 * mesmo reporter, e aqui se confere o que ele escreveu.
 */
const ROOT = join(__dirname, '../..')
const CLI = join(dirname(require.resolve('@playwright/test/package.json')), 'cli.js')

type Run = { status: number | null; output: string; report: string; round: Round; folder: string }

function run(fixture: string, folder: string, env: Record<string, string> = {}): Run {
  const config = join(__dirname, 'fixtures/playwright.config.ts')
  const { TEST_WORKER_INDEX: _index, TEST_PARALLEL_INDEX: _parallel, ...clean } = process.env
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [CLI, 'test', '--config', config, '--pass-with-no-tests'],
    {
      encoding: 'utf8',
      cwd: ROOT,
      env: { ...clean, ...env, QA_SELF_TEST_OUTPUT: folder, QA_SELF_TEST_FIXTURE: fixture },
    },
  )
  const reportFolder = join(folder, 'report')
  return {
    status,
    output: stdout + stderr,
    report: readFileSync(join(reportFolder, 'report.md'), 'utf8'),
    round: JSON.parse(readFileSync(join(reportFolder, 'round.json'), 'utf8')) as Round,
    folder: reportFolder,
  }
}

/** A linha da jornada na tabela daquela tela, coluna por coluna. */
function rowOf(report: string, screen: string, journey: string): string[] {
  const section = report.split(`## ${screen}\n`)[1]?.split('\n## ')[0] ?? ''
  const row = section.split('\n').find((l) => l.startsWith(`| ${journey} |`)) ?? ''
  return row
    .split('|')
    .slice(2, -1)
    .map((c) => c.trim())
}

test.describe('sem navegador proprio', () => {
  test.skip(({ isMobile }) => isMobile, 'a rodada de dentro ja cobre as duas telas')

  test('separa novo, conhecido, corrigido, instavel e nao coberta', () => {
    const { status, output, report, round, folder } = run(
      'mixed',
      test.info().outputPath('mixed'),
      {
        GITHUB_ACTIONS: 'true',
      },
    )

    expect(status).toBe(1)
    expect(rowOf(report, 'Desktop', 'PDV')).toEqual([
      'passou',
      '**ERRO NOVO**',
      'não se aplica',
      'passou',
      'CORRIGIDO TRI-002',
      '**ERRO NOVO**',
      'não coberta',
    ])
    expect(rowOf(report, 'Celular Android', 'PDV')[3]).toBe('conhecido TRI-001')
    expect(rowOf(report, 'Desktop', 'Emitir nota').slice(0, 3)).toEqual([
      'instável',
      'não coberta',
      'conhecido TRI-004',
    ])
    expect(new Set(rowOf(report, 'Desktop', 'Cobrar o cliente'))).toEqual(new Set(['não coberta']))
    expect(report).toContain('Fora da matriz (Desktop)')
    expect(report).toContain('a venda em dinheiro não usa provedor')
    expect(report).toMatch(/Citados que não apareceram[^#]+TRI-005/u)

    const proof = (match: (c: CaseResult) => boolean) =>
      round.cases.find(match)?.evidence.map((e) => e.label)
    expect(proof((c) => c.title === 'erro que ninguem registrou')).toEqual(
      expect.arrayContaining(['gravação', 'captura', 'passo a passo']),
    )
    expect(proof((c) => c.known.includes('TRI-001'))).toEqual(
      expect.arrayContaining(['gravação', 'captura']),
    )
    expect(proof((c) => c.title === 'fecha a venda')).toEqual([])
    for (const { path } of round.cases.flatMap((c) => c.evidence)) {
      expect(existsSync(join(folder, path)), path).toBe(true)
    }

    expect(output).toMatch(/^::warning title=Campanha de QA::TRI-002 parou de acontecer/mu)
    expect(output).toMatch(/^::error title=Campanha de QA::Erro novo: erro que ninguem registrou/mu)
  })

  test('demais telas: resultado por tela, e a que ninguem abre aparece', () => {
    const { status, output, report } = run('screens', test.info().outputPath('screens'), {
      GITHUB_ACTIONS: 'true',
    })

    expect(status).toBe(0)
    expect(report).toContain('| /app/caixa | passou | passou |')
    expect(report).toContain('| /app/agenda | conhecido TRI-001 | conhecido TRI-001 |')
    expect(report).toContain('| /app/tela-nova | **sem verificação** | **sem verificação** |')
    expect(report).toContain('Tela /app/agenda (Desktop)')
    expect(report).not.toContain('Fora da matriz')
    expect(output).toMatch(
      /^::warning title=Campanha de QA::Tela sem verificação: \/app\/tela-nova/mu,
    )
  })

  test('so conhecido e aprovado: a rodada fica verde', () => {
    const { status, report } = run('approved', test.info().outputPath('approved'))
    expect(status).toBe(0)
    expect(report).toContain('Nenhum erro novo.')
  })

  test('TRI que nao existe reprova', () => {
    const { status, report } = run('unknown-triage', test.info().outputPath('unknown'))
    expect(status).toBe(1)
    expect(report).toContain('TRI-999 não existe em docs/processo/triagem')
    expect(new Set(rowOf(report, 'Desktop', 'PDV'))).toEqual(new Set(['não rodou']))
  })

  test('falha esperada sem TRI conta como erro novo', () => {
    const { status, report } = run('no-triage', test.info().outputPath('no-triage'))
    expect(status).toBe(1)
    expect(report).toContain('Falha esperada sem registro')
  })

  test('rodada sem teste nenhum nao passa por verde', () => {
    const { status, report } = run('nothing-here', test.info().outputPath('nothing'))
    expect(status).toBe(1)
    expect(report).toContain('Nenhum teste rodou')
  })
})

test.describe('fora do PR', () => {
  test.skip(({ isMobile }) => isMobile, 'nao depende da tela')

  test('so o botao roda a campanha: nada de PR, push ou agenda', () => {
    const folder = join(ROOT, '.github/workflows')
    const callers = readdirSync(folder).filter((f) =>
      /pnpm (run )?qa\b|qa\/(playwright|run)/u.test(readFileSync(join(folder, f), 'utf8')),
    )
    expect(callers).toEqual(['campanha-qa.yml'])

    const workflow = readFileSync(join(folder, 'campanha-qa.yml'), 'utf8')
    const triggers = /^on:\n((?: .*\n|\n)+)/mu.exec(workflow)?.[1] ?? ''
    expect(triggers.match(/^ {2}\w+/gmu)).toEqual(['  workflow_dispatch'])
    expect(workflow).not.toContain('secrets.')
  })

  test('o E2E do PR nao enxerga a campanha', () => {
    const { status, stdout } = spawnSync(process.execPath, [CLI, 'test', '--list'], {
      encoding: 'utf8',
      cwd: ROOT,
    })
    expect(status).toBe(0)
    expect(stdout).toContain('1-onboarding-primeira-venda.spec.ts')
    const projects = new Set(stdout.match(/^ {2}\[\w+\]/gmu))
    expect([...projects]).toEqual(['  [chromium]'])
    expect(stdout).not.toContain('@caminho-feliz')
  })
})
