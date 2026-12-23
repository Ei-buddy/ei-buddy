import { readFileSync } from 'node:fs'
import type { AxeResults } from 'axe-core'
import { expect, test, type Page } from '@playwright/test'
import { aceitarCookies, lojaNova } from './apoio'

/**
 * Fluxo 20 — o aviso de que a politica vai mudar (NR-415, spec 014, FR-034).
 *
 * Sem mudanca anunciada no codigo, a api de verdade responde que nao ha aviso: e o
 * primeiro teste. Nos outros o anuncio e posto aqui, no navegador. Quem viu, quando e
 * as duas lojas estao provados em `apps/api/src/e2e/aviso-da-politica.test.ts`.
 */
const AXE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8')
const NOTICE = '**/api/legal/aviso-de-mudanca'
const CHANGE = {
  version: '2099-01-15',
  summary: 'Os registros de uso das telas passam a ficar guardados por seis meses.',
}

/** A api com um anuncio: guarda o que foi registrado, e pode falhar ao registrar. */
async function announce(page: Page) {
  const api = { seen: [] as unknown[], recordFails: false }
  await page.route(NOTICE, (route) =>
    route.fulfill({ json: { change: api.seen.length === 0 ? CHANGE : null } }),
  )
  await page.route(`${NOTICE}/visto`, async (route) => {
    if (api.recordFails) return route.abort()
    api.seen.push(route.request().postDataJSON())
    return route.fulfill({ json: { change: null } })
  })
  return api
}

const notice = (page: Page) =>
  page.getByRole('region', { name: 'Mudança na Política de Privacidade' })
const understood = (page: Page) => notice(page).getByRole('button', { name: 'Entendi' })

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('nr:tutorial-visto', '1'))
  await lojaNova(page.request)
})

test('sem mudanca anunciada, a api responde que nao ha aviso e nada aparece', async ({ page }) => {
  const answer = page.waitForResponse(NOTICE)
  await page.goto('/app')
  expect(await (await answer).json()).toEqual({ change: null })
  await expect(page.locator('h1').first()).toBeVisible()
  await expect(notice(page)).toHaveCount(0)
})

test('diz a data, leva a politica publica, e "Entendi" encerra para sempre', async ({ page }) => {
  const api = await announce(page)
  await page.goto('/app')
  await aceitarCookies(page)
  await expect(notice(page)).toContainText('A Política de Privacidade muda em 15/01/2099.')
  await expect(notice(page)).toContainText(CHANGE.summary)

  const opened = page.waitForEvent('popup')
  await notice(page).getByRole('link', { name: 'Ver o que muda' }).click()
  const policy = await opened
  expect(new URL(policy.url()).pathname).toBe('/politica-de-privacidade')
  await expect(policy.getByRole('heading', { name: 'Política de Privacidade' })).toBeVisible()
  await policy.close()
  /* Aparecer e abrir o link nao contam como visto. */
  expect(api.seen).toEqual([])

  await understood(page).click()
  await expect(notice(page)).toHaveCount(0)
  await expect.poll(() => api.seen).toEqual([{ version: CHANGE.version }])
  await page.reload()
  await expect(page.locator('h1').first()).toBeVisible()
  await expect(notice(page)).toHaveCount(0)
})

test('no meio da venda, nao toma o foco nem o que ja foi digitado', async ({ page }) => {
  await announce(page)
  await page.goto('/app/vendas/nova')
  await aceitarCookies(page)
  await expect(notice(page)).toBeVisible()
  await page.getByRole('button', { name: /Seguir sem identificar/ }).click()

  /* O aviso esta na tela, e a venda anda por baixo dele. */
  const search = page.getByRole('searchbox', { name: 'Buscar produto' })
  await search.click()
  await search.pressSequentially('789')
  await expect(notice(page)).toBeVisible()
  await understood(page).click()

  await expect(notice(page)).toHaveCount(0)
  await expect(search).toBeFocused()
  await expect(search).toHaveValue('789')
})

test('so com o teclado, e a falha ao registrar nao prende ninguem', async ({ page }) => {
  const api = await announce(page)
  api.recordFails = true
  await page.goto('/app')
  await aceitarCookies(page)
  await notice(page).getByRole('link', { name: 'Ver o que muda' }).focus()
  await page.keyboard.press('Tab')
  await expect(understood(page)).toBeFocused()
  await page.keyboard.press('Enter')

  /* Fecha mesmo sem registrar, o painel continua, e o aviso volta no proximo acesso. */
  await expect(notice(page)).toHaveCount(0)
  await page.getByRole('link', { name: 'Clientes', exact: true }).first().click()
  await expect(page).toHaveURL(/\/app\/clientes/)
  await expect(notice(page)).toHaveCount(0)

  api.recordFails = false
  await page.reload()
  await expect(notice(page)).toBeVisible()
})

for (const { name, width, theme } of [
  { name: 'no computador, tema escuro', width: 1366, theme: 'dark' },
  { name: 'no computador, tema claro', width: 1366, theme: 'light' },
  { name: 'no celular, tema escuro', width: 390, theme: 'dark' },
  { name: 'no celular, tema claro', width: 390, theme: 'light' },
]) {
  test(`passa na WCAG AA e cabe na largura ${name}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 860 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.addInitScript((t) => localStorage.setItem('nr:tema-painel', t), theme)
    await announce(page)
    await page.goto('/app')
    await aceitarCookies(page)
    await expect(notice(page)).toBeVisible()

    await page.evaluate(AXE)
    const { violations } = await page.evaluate(() =>
      (
        window as unknown as { axe: { run: (d: string, o: object) => Promise<AxeResults> } }
      ).axe.run('[aria-label="Mudança na Política de Privacidade"]', {
        runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'],
      }),
    )
    expect(violations.flatMap((v) => v.nodes.map((n) => `${v.id} · ${n.html}`))).toEqual([])
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    )
    expect(overflow).toBeLessThanOrEqual(1)
    await page.screenshot({ path: info.outputPath('aviso.png') })
  })
}
