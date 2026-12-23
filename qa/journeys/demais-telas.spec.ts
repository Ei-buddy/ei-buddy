import { aceitarCookies } from '../../e2e/apoio'
import type { Page } from '@playwright/test'
import { checkAccessibility } from '../accessibility'
import { expect, screenCheck, test } from '../campaign'
import { checkConsole, watchConsole } from '../console'
import { APP_FOLDER, routesOf, visitorOf } from '../routes'
import {
  grantSuperAdmin,
  knownErrorsOf,
  openStore,
  recipeFor,
  revokeSuperAdmin,
  type Recipe,
  type Target,
} from './screens-support'

/**
 * As demais telas do site — NR-428, FR-010 e FR-011 da spec 015: cada uma abre,
 * nao escreve erro no console e passa na acessibilidade automatica.
 */
const HTTP_OK = 200
const HTTP_NOT_FOUND = 404

const superAdmins: string[] = []

test.afterEach(async () => {
  for (const userId of superAdmins.splice(0)) await revokeSuperAdmin(userId)
})

/** A tela certa, pronta: sem isto, um desvio para o login passaria por tela boa. */
async function expectOpened(page: Page, target: Target, recipe: Recipe): Promise<void> {
  await expect(page.getByRole('status', { name: 'Carregando' })).toHaveCount(0)
  await expect(page.getByText('Conferindo seu acesso...')).toHaveCount(0)
  await expect(page.getByRole('heading').first()).toBeVisible()
  expect(new URL(page.url()).pathname).toBe(recipe.arrivesAt ?? target.path)
  if (target.shows !== undefined) {
    /* So no miolo: o nome da pessoa esta tambem no menu, ate escondido. */
    await expect(page.getByRole('main').getByText(target.shows).first()).toBeVisible()
  }
  if (target.filled !== undefined) {
    await expect
      .poll(() =>
        page.locator('input').evaluateAll((all) => all.map((e) => (e as HTMLInputElement).value)),
      )
      .toContain(target.filled)
  }
  await expect(page.getByText('sua conta não tem esse acesso')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Não deu para abrir esta tela' })).toHaveCount(0)
  if (recipe.isNotFound) return
  await expect(page.getByRole('heading', { name: 'Página não encontrada' })).toHaveCount(0)
}

async function verifyScreen(page: Page, route: string, recipe: Recipe): Promise<void> {
  /* A visita guiada cobriria a tela na primeira entrada. */
  await page.addInitScript(() => localStorage.setItem('nr:tutorial-visto', '1'))
  const visitor = visitorOf(route)
  const store = visitor === 'visitor' ? undefined : await openStore(page)
  if (visitor === 'super-admin' && store !== undefined) {
    superAdmins.push(store.userId)
    await grantSuperAdmin(store.userId)
  }
  const target = recipe.target?.(store) ?? { path: route }
  const status = recipe.isNotFound ? HTTP_NOT_FOUND : HTTP_OK

  const watched = watchConsole(page, {
    expectedDocumentStatus: recipe.isNotFound ? HTTP_NOT_FOUND : undefined,
  })
  const response = await page.goto(target.path)
  expect(response?.status(), target.path).toBe(status)
  await aceitarCookies(page)
  await page.waitForLoadState('networkidle')
  await expectOpened(page, target, recipe)
  await checkAccessibility(page, route)
  checkConsole(watched, route)
}

/* Uma por arquivo de rota: a tela nova entra aqui sem ninguem lembrar dela. */
for (const route of routesOf(APP_FOLDER)) {
  const recipe = recipeFor(route)
  if (recipe === undefined) continue
  test(`${route} abre sem erro`, screenCheck(route, knownErrorsOf(route)), async ({ page }) => {
    await verifyScreen(page, route, recipe)
  })
}
