import { readFileSync } from 'node:fs'
import type { AxeResults } from 'axe-core'
import { expect, test, type Page } from '@playwright/test'
import { aceitarCookies, lojaNova } from './apoio'

/**
 * Fluxo 19 — "Contas encerradas" na Plataforma (NR-416, spec 014, FR-037).
 *
 * Como no fluxo 18: quem nao pode e barrado pela api de verdade, e nos outros
 * testes o perfil e as respostas sao trocados no navegador. A exclusao em si, com
 * varias lojas guardadas, esta provada em `apps/api/src/e2e/contas-encerradas.test.ts`.
 */
const AXE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8')
const SCREEN = '/app/plataforma/contas-encerradas'

type Deletion = { status: string; failure: string | null; completedAt: string | null }

const account = (n: number, companyName: string, deletion: Deletion | null = null) => ({
  companyId: `3f0c1c52-5d0f-4c1e-9a55-${String(n).padStart(12, '0')}`,
  companyName,
  closedAt: '2026-12-10T15:00:00.000Z',
  deletableFrom: '2026-12-10T16:00:00.000Z',
  deletion: deletion && {
    ...deletion,
    requestedAt: '2026-12-11T15:00:00.000Z',
    requestedBy: 'Pessoa do Suporte',
  },
})

const state = (status: string, failure: string | null = null): Deletion => ({
  status,
  failure,
  completedAt: status === 'completed' ? '2026-12-14T12:00:00.000Z' : null,
})

const BAKERY = 'Padaria e Confeitaria Nossa Senhora do Bom Caminho LTDA'
const MARKET = 'Mercado da Ana'

type Account = ReturnType<typeof account>

/** A Plataforma de mentira: guarda as lojas e responde como a api. */
async function asSuperAdmin(page: Page, accounts: Account[]) {
  const platform = {
    accounts,
    isConfigured: true,
    listFails: false,
    /** Como termina o proximo pedido. */
    next: state('queued'),
    asked: [] as string[],
  }
  await page.route('**/api/perfil', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...(await response.json()), isPlatformAdmin: true } })
  })
  await page.route('**/api/admin/contas-encerradas', (route) =>
    platform.listFails
      ? route.fulfill({
          status: 500,
          json: { error: { code: 'INTERNAL_ERROR', message: 'Não foi possível concluir agora.' } },
        })
      : route.fulfill({
          json: { isDeletionConfigured: platform.isConfigured, accounts: platform.accounts },
        }),
  )
  await page.route('**/api/admin/empresas/*/eventos-de-uso{,/conferencia}', async (route) => {
    const { pathname } = new URL(route.request().url())
    const id = pathname.split('/')[4]!
    platform.asked.push(`${route.request().method()} ${id}`)
    platform.accounts = platform.accounts.map((a) =>
      a.companyId === id ? { ...account(0, a.companyName, platform.next), companyId: id } : a,
    )
    await route.fulfill({ json: platform.accounts.find((a) => a.companyId === id) })
  })
  return platform
}

const rowOf = (page: Page, name: string) =>
  page.getByRole('table', { name: 'Lojas encerradas' }).getByRole('row').filter({ hasText: name })

test('a dona de uma loja e barrada na tela e nas rotas', async ({ page }) => {
  await lojaNova(page.request)
  await page.goto(SCREEN)
  await expect(page.getByText('sua conta não tem esse acesso')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Contas encerradas' })).toHaveCount(0)

  const events = `/api/admin/empresas/${crypto.randomUUID()}/eventos-de-uso`
  const list = await page.request.get('/api/admin/contas-encerradas')
  const remove = await page.request.delete(events)
  const check = await page.request.post(`${events}/conferencia`)
  expect([list.status(), remove.status(), check.status()]).toEqual([403, 403, 403])
  expect(await list.text()).not.toContain('accounts')
})

test('so com o teclado: confirma, ve a falha, tenta de novo e confere', async ({ page }) => {
  await lojaNova(page.request)
  const platform = await asSuperAdmin(page, [account(1, BAKERY), account(2, MARKET)])
  await page.goto('/app/plataforma/filas')
  await aceitarCookies(page)
  await page.getByRole('link', { name: 'Contas encerradas' }).click()
  await expect(rowOf(page, MARKET)).toContainText('Ainda não apagados')

  /* Desistir nao pede nada. */
  await page.getByRole('button', { name: `Apagar registros: ${BAKERY}` }).focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('alertdialog', { name: 'Apagar os registros de uso?' })
  await expect(dialog).toContainText(BAKERY)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  expect(platform.asked).toEqual([])

  platform.next = state('failed', 'unavailable')
  await page.getByRole('button', { name: `Apagar registros: ${BAKERY}` }).focus()
  await page.keyboard.press('Enter')
  await dialog.getByRole('button', { name: 'Apagar registros' }).focus()
  await page.keyboard.press('Enter')
  await expect(rowOf(page, BAKERY)).toContainText('Não deu para apagar')
  await expect(rowOf(page, BAKERY)).toContainText('Espere alguns minutos e tente de novo.')
  await expect(rowOf(page, BAKERY)).toContainText('Pedido por Pessoa do Suporte em')
  /* O botao mudou de nome: o foco fica na lista, e nao no comeco da pagina. */
  await expect(page.getByRole('region', { name: 'Lojas encerradas' })).toBeFocused()

  platform.next = state('queued')
  await page.getByRole('button', { name: `Tentar de novo: ${BAKERY}` }).focus()
  await page.keyboard.press('Enter')
  await dialog.getByRole('button', { name: 'Apagar registros' }).focus()
  await page.keyboard.press('Enter')
  await expect(rowOf(page, BAKERY)).toContainText('Na fila para apagar')

  platform.next = state('completed')
  await page.getByRole('button', { name: `Conferir: ${BAKERY}` }).focus()
  await page.keyboard.press('Enter')
  await expect(rowOf(page, BAKERY)).toContainText('O serviço de medição confirmou em')
  await expect(rowOf(page, BAKERY).getByRole('button')).toHaveCount(0)

  const id = account(1, BAKERY).companyId
  expect(platform.asked).toEqual([`DELETE ${id}`, `DELETE ${id}`, `POST ${id}`])
  await expect(rowOf(page, MARKET)).toContainText('Ainda não apagados')
})

test('carregando, erro com tentar de novo, nenhuma loja, e sem a chave', async ({ page }) => {
  await lojaNova(page.request)
  const platform = await asSuperAdmin(page, [])
  platform.listFails = true
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/api/admin/contas-encerradas', async (route) => {
    await held
    await route.fallback()
  })

  await page.goto(SCREEN)
  await expect(page.getByRole('status', { name: 'Carregando' })).toBeVisible()
  release()
  await expect(page.getByRole('alert').filter({ hasText: 'Não deu para carregar' })).toBeVisible()

  platform.listFails = false
  await page.getByRole('button', { name: 'Tentar de novo' }).click()
  await expect(page.getByText('Nenhuma loja encerrou a conta')).toBeVisible()

  platform.isConfigured = false
  platform.accounts = [account(1, BAKERY)]
  await page.reload()
  await expect(page.getByText('A exclusão dos registros não está configurada.')).toBeVisible()
  await expect(rowOf(page, BAKERY)).toBeVisible()
  await expect(rowOf(page, BAKERY).getByRole('button')).toHaveCount(0)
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
    await page.addInitScript((t) => {
      localStorage.setItem('nr:tema-painel', t)
      localStorage.setItem('nr:tutorial-visto', '1')
    }, theme)
    await lojaNova(page.request)
    const platform = await asSuperAdmin(page, [
      account(1, BAKERY),
      account(2, MARKET, state('failed', 'shared_profile')),
      account(3, 'Papelaria', state('queued')),
      account(4, 'Doceria', state('completed')),
      account(5, 'Floricultura', state('nothing_found')),
    ])
    await page.goto(SCREEN)
    await aceitarCookies(page)
    await expect(rowOf(page, 'Floricultura')).toContainText('Nada para apagar')

    const problems = async (scope: string) => {
      await page.evaluate(AXE)
      const { violations } = await page.evaluate(
        (where) =>
          (
            window as unknown as { axe: { run: (d: string, o: object) => Promise<AxeResults> } }
          ).axe.run(where, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] }),
        scope,
      )
      return violations.flatMap((v) => v.nodes.map((n) => `${v.id} · ${n.target.join(' ')}`))
    }
    /* So a tela: a barra do painel e do fluxo 15. */
    expect(await problems('main')).toEqual([])
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    )
    expect(overflow).toBeLessThanOrEqual(1)
    await page.screenshot({ path: info.outputPath('tela.png'), fullPage: true })

    await page.getByRole('button', { name: `Apagar registros: ${BAKERY}` }).click()
    await expect(page.getByRole('alertdialog')).toBeVisible()
    expect(await problems('[role=alertdialog]')).toEqual([])
    await page.screenshot({ path: info.outputPath('confirmacao.png') })
    expect(platform.asked).toEqual([])

    platform.isConfigured = false
    await page.reload()
    await expect(page.getByRole('note')).toBeVisible()
    expect(await problems('main')).toEqual([])
  })
}
