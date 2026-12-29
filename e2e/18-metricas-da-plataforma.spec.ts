import { readFileSync } from 'node:fs'
import type { AxeResults } from 'axe-core'
import { expect, test, type Page } from '@playwright/test'
import { aceitarCookies, lojaNova } from './apoio'

/**
 * Fluxo 18 — "Metricas" na Plataforma (NR-411, spec 014, FR-021 a FR-025).
 *
 * Quem nao pode e barrado pela api de verdade. O Super Admin nao se cria pela
 * tela (so pelo comando do banco), entao nos outros testes o perfil e a leitura
 * sao trocados aqui, no navegador: as contas ja estao provadas em `core` e em
 * `apps/api/src/e2e/metricas-da-plataforma.test.ts`.
 */
const AXE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8')
const SCREEN = '/app/plataforma/metricas'

const usage = (turns: number, costUsdMicros: number | null, unpricedTurns = 0) => ({
  turns,
  inputTokens: turns * 1_500,
  outputTokens: turns * 200,
  averageDurationMs: turns === 0 ? null : 2_340,
  costUsdMicros,
  unpricedTurns,
})

const metric = (id: string, unit: string, values: object) => ({
  id,
  definition: `A definição da ${id}, em uma frase comprida o bastante para quebrar a linha.`,
  unit,
  numeratorUnit: 'stores',
  denominatorUnit: 'stores',
  ...values,
})
const ok = (value: number, numerator: number, denominator: number) => ({
  status: 'ok',
  value,
  numerator,
  denominator,
})

const STEPS = [
  'account_created',
  'company_data_completed',
  'first_product',
  'first_sale',
  'second_week_sale',
]
const store = (name: string, done: number, daysStalled: number | null, isTest = false) => ({
  companyId: `3f0c1c52-5d0f-4c1e-9a55-${name.length.toString().padStart(12, '0')}`,
  companyName: name,
  isTest,
  isClosed: false,
  steps: STEPS.map((step, index) => ({
    step,
    completedAt: index < done ? `2026-12-0${index + 1}T15:00:00.000Z` : null,
  })),
  currentStep: STEPS[done] ?? null,
  daysStalled,
})

type Store = ReturnType<typeof store>
const STALLED = 'Papelaria e Presentes Nossa Senhora do Bom Caminho LTDA'

/** A Plataforma de mentira: guarda as lojas e responde como a api. */
async function asSuperAdmin(page: Page, stores: Store[]) {
  const platform = { stores, failing: false, asked: [] as string[] }
  await page.route('**/api/perfil', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...(await response.json()), isPlatformAdmin: true } })
  })
  await page.route('**/api/admin/empresas/*/teste', async (route) => {
    const id = new URL(route.request().url()).pathname.split('/').at(-2)
    const { isTest } = route.request().postDataJSON() as { isTest: boolean }
    platform.stores = platform.stores.map((s) => (s.companyId === id ? { ...s, isTest } : s))
    await route.fulfill({ status: 204 })
  })
  await page.route('**/api/admin/metricas?*', async (route) => {
    const query = new URL(route.request().url()).searchParams
    platform.asked.push(query.toString())
    if (platform.failing) {
      const error = { code: 'INTERNAL_ERROR', message: 'Não foi possível concluir agora.' }
      return route.fulfill({ status: 500, json: { error } })
    }
    return route.fulfill({
      json: answer(platform.stores, query.get('month')!, query.get('stores')!),
    })
  })
  return platform
}

const answer = (stores: Store[], month: string, wanted: string) => {
  const chosen = stores.filter((s) => s.isTest === (wanted === 'test'))
  const share = {
    ...metric('M7', 'share', { status: 'ok', value: 0.054 }),
    numerator: 5_400_000,
    denominator: 99_900_000,
  }
  return {
    period: { month, from: `${month}-01`, to: `${month}-22`, isPartial: true },
    stores: wanted,
    storeCounts: {
      real: stores.filter((s) => !s.isTest).length,
      test: stores.filter((s) => s.isTest).length,
    },
    metrics: [
      metric('M1', 'share', {
        status: 'no_data',
        reason: 'no_store_old_enough',
        numerator: 0,
        denominator: 0,
      }),
      metric('M2', 'share', ok(2 / 3, 2, 3)),
      metric('M3', 'seconds', ok(184_000, 1, 3)),
      metric('M4', 'sales_per_week', ok(12.5, 25, 2)),
      metric('M5', 'share', ok(0.9, 9, 10)),
      metric('M6', 'share', ok(0.25, 1, 4)),
      share,
    ],
    funnel: chosen,
    aiUsage: {
      total: usage(12, 12_345, 4),
      platformAdminTotal: usage(2, 900),
      byCompany: chosen.slice(0, 1).map(({ companyId, companyName }) => ({
        companyId,
        companyName,
        usage: usage(12, 12_345, 4),
        platformAdminUsage: usage(2, 900),
        costShare: share,
      })),
    },
  }
}

const STORES = [store(STALLED, 2, 3), store('Loja da Ana', 5, null), store('Do time', 1, 9, true)]

const rowOf = (page: Page, table: string, name: string) =>
  page.getByRole('table', { name: table }).getByRole('row').filter({ hasText: name })

test('a dona de uma loja e barrada na tela e na rota', async ({ page }) => {
  await lojaNova(page.request)
  await page.goto(SCREEN)
  await expect(page.getByText('sua conta não tem esse acesso')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Métricas' })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Métricas' })).toHaveCount(0)

  const read = await page.request.get('/api/admin/metricas')
  expect(read.status()).toBe(403)
  expect(await read.text()).not.toContain('funnel')
  const mark = await page.request.put(`/api/admin/empresas/${crypto.randomUUID()}/teste`, {
    data: { isTest: true },
  })
  expect(mark.status()).toBe(403)
})

test('a api nega mesmo quando a tela acha que pode', async ({ page }) => {
  await lojaNova(page.request)
  await asSuperAdmin(page, STORES)
  await page.unroute('**/api/admin/metricas?*')
  await page.goto(SCREEN)
  await expect(page.getByText('Acesso negado')).toBeVisible()
  await expect(page.getByRole('table')).toHaveCount(0)
})

test('numeros com contagem e definicao, loja parada, e custo que nao se confunde', async ({
  page,
}) => {
  await lojaNova(page.request)
  const platform = await asSuperAdmin(page, STORES)
  await page.goto('/app/plataforma/filas')
  await aceitarCookies(page)
  await page.getByRole('link', { name: 'Métricas' }).click()

  await expect(page.getByText('2 lojas reais entram na conta.')).toContainText(
    '1 loja ficou de fora por ser de teste.',
  )
  await expect(page.getByText('Os números são parciais')).toBeVisible()
  expect(platform.asked.at(-1)).toMatch(/^month=\d{4}-\d{2}&stores=real$/)

  const m1 = rowOf(page, 'M1 a M7', 'M1 ·')
  await expect(m1).toContainText('Ainda sem dados')
  await expect(m1).toContainText('Nenhuma loja completou 30 dias')
  await expect(m1).not.toContainText('%')
  const m2 = rowOf(page, 'M1 a M7', 'M2 ·')
  await expect(m2).toContainText('66,7%')
  await expect(m2).toContainText('2 de 3 vendas')
  await expect(m2).toContainText('A definição da M2')

  const stalled = rowOf(page, 'Funil por loja', STALLED)
  await expect(stalled).toContainText('Primeiro produto')
  await expect(stalled).toContainText('parada há 3 dias')
  await expect(stalled).toContainText(`ID ${STORES[0]!.companyId}`)

  const cost = rowOf(page, 'Custo de IA por loja', STALLED)
  await expect(cost).toContainText(/ao menos US\$\s0,0123/)
  await expect(cost).toContainText('4 mensagens sem preço conhecido')
  await expect(cost).toContainText(/R\$\s5,40 de R\$\s99,90/)
})

test('so com o teclado: marca a loja como teste, ve o resultado e troca o filtro', async ({
  page,
}) => {
  await lojaNova(page.request)
  const platform = await asSuperAdmin(page, STORES)
  await page.goto(SCREEN)
  await aceitarCookies(page)

  await page.getByRole('button', { name: `Marcar como teste: ${STALLED}` }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByText(`${STALLED} agora é loja de teste`)).toBeVisible()
  await expect(rowOf(page, 'Funil por loja', STALLED)).toHaveCount(0)
  await expect(page.getByText('1 loja real entra na conta.')).toContainText('2 lojas ficaram')
  /* O botao saiu com a loja: o foco fica no funil, e nao no comeco da pagina. */
  await expect(page.getByRole('region', { name: 'Funil por loja' })).toBeFocused()

  await page.getByLabel('Mês', { exact: true }).focus()
  await page.keyboard.press('Tab')
  await expect(page.getByLabel('Lojas', { exact: true })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(rowOf(page, 'Funil por loja', STALLED)).toBeVisible()
  expect(platform.asked.at(-1)).toContain('stores=test')
})

test('carregando, erro com tentar de novo, e nenhuma loja', async ({ page }) => {
  await lojaNova(page.request)
  const platform = await asSuperAdmin(page, [])
  platform.failing = true
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/api/admin/metricas?*', async (route) => {
    await held
    await route.fallback()
  })

  await page.goto(SCREEN)
  await expect(page.getByRole('status', { name: 'Carregando' })).toBeVisible()
  release()
  await expect(page.getByRole('alert').filter({ hasText: 'Não deu para carregar' })).toBeVisible()

  platform.failing = false
  await page.getByRole('button', { name: 'Tentar de novo' }).click()
  await expect(page.getByText('Nenhuma loja real ainda')).toBeVisible()
  await expect(page.getByRole('table')).toHaveCount(0)
})

for (const { name, width, theme } of [
  { name: 'no computador, tema escuro', width: 1366, theme: 'dark' },
  { name: 'no computador, tema claro', width: 1366, theme: 'light' },
  { name: 'no celular, tema escuro', width: 390, theme: 'dark' },
  { name: 'no celular, tema claro', width: 390, theme: 'light' },
]) {
  test(`passa na WCAG AA e cabe na largura ${name}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 860 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.addInitScript((t) => {
      localStorage.setItem('nr:tema-painel', t)
      localStorage.setItem('nr:tutorial-visto', '1')
    }, theme)
    await lojaNova(page.request)
    await asSuperAdmin(page, STORES)
    await page.goto(SCREEN)
    await aceitarCookies(page)
    await expect(page.getByRole('table')).toHaveCount(3)

    await page.evaluate(AXE)
    /* So a tela: a barra do painel e do fluxo 15. */
    const { violations } = await page.evaluate(() =>
      (
        window as unknown as { axe: { run: (d: string, o: object) => Promise<AxeResults> } }
      ).axe.run('main', { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] }),
    )
    expect(
      violations.flatMap((v) => v.nodes.map((n) => `${v.id} · ${n.target.join(' ')}`)),
    ).toEqual([])
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    )
    expect(overflow).toBeLessThanOrEqual(1)
  })
}
