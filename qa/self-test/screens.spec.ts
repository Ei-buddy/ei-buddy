import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { consoleFindings, watchConsole } from '../console'
import { renderReport, type CaseResult, type Round } from '../report'
import { APP_FOLDER, routesOf, visitorOf } from '../routes'

/** A verificacao das demais telas (NR-428): a lista, o console e o relatorio. */
test.describe('lista das telas', () => {
  test.skip(({ isMobile }) => isMobile, 'nao depende da tela')

  const appWith = (files: string[]): string => {
    const folder = test.info().outputPath('app')
    for (const file of files) {
      mkdirSync(dirname(join(folder, file)), { recursive: true })
      writeFileSync(join(folder, file), '')
    }
    return folder
  }

  test('sai dos arquivos de rota, sem grupo, pasta privada nem rota de api', () => {
    const folder = appWith([
      'page.tsx',
      'not-found.tsx',
      '(auth)/login/page.tsx',
      'app/clientes/[id]/page.tsx',
      'app/[...resto]/page.tsx',
      'app/not-found.tsx',
      'loja/not-found.tsx',
      'loja/page.ts',
      '_componentes/page.tsx',
      '@modal/(.)produto/page.tsx',
      'api/clientes/route.ts',
      'app/clientes/layout.tsx',
      'app/clientes/page.test.tsx',
    ])

    expect(routesOf(folder)).toEqual(
      [
        '/',
        '/app/[...resto]',
        '/app/clientes/[id]',
        '/loja',
        '/loja/not-found',
        '/login',
        '/not-found',
      ].sort(),
    )
  })

  test('acha as telas do site de verdade', () => {
    const routes = routesOf(APP_FOLDER)
    expect(routes).toEqual(
      expect.arrayContaining(['/', '/login', '/app', '/app/caixa', '/not-found']),
    )
    expect(routes.filter((r) => r.includes('(') || r.startsWith('/api'))).toEqual([])
  })

  test('quem entra em cada tela sai do endereco dela', () => {
    expect(visitorOf('/')).toBe('visitor')
    expect(visitorOf('/encerrar-conta')).toBe('visitor')
    expect(visitorOf('/apresentacao')).toBe('visitor')
    expect(visitorOf('/app')).toBe('owner')
    expect(visitorOf('/app/caixa')).toBe('owner')
    expect(visitorOf('/app/plataforma/filas')).toBe('super-admin')
  })
})

test.describe('erro no console', () => {
  const ORIGIN = 'http://tela.invalid'

  /* Servidor de mentira dentro do navegador: nenhuma porta e usada. */
  async function open(page: Page, body: string, documentStatus = 200): Promise<void> {
    await page.route(`${ORIGIN}/**`, (route) => {
      const { pathname } = new URL(route.request().url())
      if (pathname === '/api/perfil') return route.fulfill({ status: 500, body: '' })
      return route.fulfill({ status: documentStatus, contentType: 'text/html', body })
    })
    await page.goto(`${ORIGIN}/tela`)
    await page.waitForLoadState('networkidle')
  }

  test('pega o console.error, o erro de script e o pedido que falhou', async ({ page }) => {
    const watched = watchConsole(page)
    await open(
      page,
      `<script>console.log('ola'); console.warn('cuidado'); console.error('quebrou a lista')</script>
       <script>throw new Error('estourou')</script>
       <script>fetch('/api/perfil?x=1')</script>`,
    )

    const findings = consoleFindings(watched, 'caixa')

    expect(findings).toHaveLength(3)
    expect(findings).toContain('caixa · quebrou a lista')
    expect(findings).toContain('caixa · estourou')
    expect(findings.join('\n')).toMatch(
      /^caixa · Failed to load resource.*500.*\(\/api\/perfil\)$/mu,
    )
  })

  test('o 404 esperado e so o da propria pagina', async ({ page }) => {
    const watched = watchConsole(page, { expectedDocumentStatus: 404 })
    await open(page, `<script>fetch('/api/perfil')</script>`, 404)

    expect(consoleFindings(watched, 'nao achada')).toEqual([
      expect.stringMatching(/^nao achada · .*500.*\(\/api\/perfil\)$/u),
    ])
  })
})

test.describe('relatorio das demais telas', () => {
  test.skip(({ isMobile }) => isMobile, 'nao depende da tela')

  const opened = (route: string, screen: 'desktop' | 'celular'): CaseResult => ({
    title: `${route} abre`,
    location: 'qa/journeys/demais-telas.spec.ts:1',
    route,
    screen,
    outcome: 'passed',
    known: [],
    fixed: [],
    unseen: [],
    errors: [],
    evidence: [],
    seconds: 1,
  })
  const round = (extra: Partial<Round>): Round => ({
    startedAt: '2026-12-23T00:00:00.000Z',
    journeys: [],
    screens: ['desktop', 'celular'],
    partial: false,
    cases: [],
    problems: [],
    triage: {},
    ...extra,
  })
  const render = (extra: Partial<Round>) =>
    renderReport(round(extra), { evidence: (p) => p, triage: (id) => id })

  test('tela sem verificacao aparece com o nome dela', () => {
    const report = render({
      routes: ['/app/caixa', '/app/tela-nova/[id]'],
      cases: [opened('/app/caixa', 'desktop'), opened('/app/caixa', 'celular')],
    })

    expect(report).toContain('| /app/caixa | passou | passou |')
    expect(report).toContain(
      '| /app/tela-nova/\\[id\\] | **sem verificação** | **sem verificação** |',
    )
    expect(report).toContain('1 tela sem verificação')
    expect(report).toContain('2 de 4 verificações de tela com resultado')
    expect(report).not.toContain('células com resultado')
  })

  test('rodada com filtro extra nao acusa tela que so nao foi chamada', () => {
    const report = render({ routes: ['/app/caixa'], partial: true })

    expect(report).toContain('| /app/caixa | não rodou | não rodou |')
    expect(report).not.toContain('sem verificação')
  })

  test('rodada de uma jornada nao fala das demais telas', () => {
    expect(render({ journeys: ['pdv'] })).not.toContain('Demais telas')
  })
})
