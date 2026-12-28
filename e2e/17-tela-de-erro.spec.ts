import { readFileSync } from 'node:fs'
import type { AxeResults } from 'axe-core'
import { expect, test, type Page } from '@playwright/test'
import { aceitarCookies, lojaNova } from './apoio'

/**
 * Fluxo 17 — a tela que quebra (NR-404, spec 014).
 *
 * O erro e provocado daqui, trocando a resposta que o navegador recebe: nao ha
 * rota, botao nem parametro que quebre uma tela de proposito. O resto e o de
 * verdade, ate o chamado gravado no banco.
 */
const AXE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8')

const CPF = '529.982.247-25'
const NAME = 'Maria Souza'
const CODE = /^[0-9a-f]{32}$/

type Ticket = { id: string; protocol: string; subject: string; messages: { body: string }[] }

/** A lista de clientes passa a trazer um nome que a tela nao sabe desenhar. */
const poisonCustomers = (page: Page) =>
  page.route(/\/api\/clientes\?/, async (route) => {
    const fields = ['zipCode', 'street', 'number', 'district', 'city', 'state']
    const address = Object.fromEntries(fields.map((field) => [field, null]))
    const customers = [
      { id: crypto.randomUUID(), name: { [NAME]: CPF }, document: CPF, phone: CPF, address },
    ]
    await route.fulfill({ json: { customers, total: 1, page: 1, pageSize: 24 } })
  })

/** Quebra a tela de clientes enquanto a pessoa digita na busca. */
async function breakCustomers(page: Page): Promise<string> {
  await page.goto('/app/clientes')
  await aceitarCookies(page)
  /* A primeira busca termina antes: senao e ela que quebra, sem nada digitado. */
  await expect(page.getByText('Nenhum cliente cadastrado')).toBeVisible()
  await poisonCustomers(page)
  await page.getByRole('searchbox', { name: 'Buscar cliente' }).fill(`${NAME} ${CPF}`)
  await expect(page.getByRole('heading', { name: 'Não deu para abrir esta tela' })).toBeVisible()
  return codeOnScreen(page)
}

async function codeOnScreen(page: Page): Promise<string> {
  const code = (await page.locator('code').innerText()).trim()
  expect(code).toMatch(CODE)
  return code
}

async function ticketsOf(page: Page): Promise<Ticket[]> {
  const list = (await (await page.request.get('/api/suporte/chamados')).json()) as {
    tickets: Ticket[]
  }
  return Promise.all(
    list.tickets.map(async ({ id }) =>
      (await page.request.get(`/api/suporte/chamados/${id}`)).json(),
    ),
  )
}

async function violationsOf(page: Page): Promise<string[]> {
  await page.evaluate(AXE)
  const { violations } = await page.evaluate(() =>
    (
      window as unknown as { axe: { run: (d: Document, o: object) => Promise<AxeResults> } }
    ).axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] }),
  )
  return violations.flatMap((v) => v.nodes.map((n) => `${v.id} · ${n.target.join(' ')}`))
}

test('no painel: so com o teclado, avisa o suporte, e o chamado leva so o combinado', async ({
  page,
}) => {
  await lojaNova(page.request)
  const code = await breakCustomers(page)

  /* O leitor de tela comeca pelo titulo, e a ordem segue a da tela. */
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Tentar de novo' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Avisar o suporte' })).toBeFocused()

  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  const result = page.getByRole('status').filter({ hasText: 'Aviso enviado' })
  await expect(result).toBeVisible()
  await expect(page.getByRole('button', { name: 'Suporte avisado' })).toBeFocused()
  await page.keyboard.press('Enter')

  const tickets = await ticketsOf(page)
  expect(tickets).toHaveLength(1)
  await expect(result).toContainText(tickets[0]!.protocol)
  expect(tickets[0]!.subject).toBe(`Erro na tela, código ${code}`)
  expect(tickets[0]!.messages[0]!.body).toMatch(
    new RegExp(`Código do erro: ${code}\\nTela: /app/clientes\\nVersão: \\S.*$`),
  )
  expect(JSON.stringify(tickets)).not.toMatch(/Maria|Souza|529|slice/)

  /* O menu continua levando para as outras telas. */
  await page.getByRole('link', { name: 'Produtos' }).first().click()
  await expect(page).toHaveURL(/\/app\/produtos$/)
  await expect(page.getByRole('heading', { name: 'Não deu para abrir esta tela' })).toHaveCount(0)
})

test('ao trocar de tela pelo menu, o aviso leva a tela que quebrou, e nao a anterior', async ({
  page,
}) => {
  await lojaNova(page.request)
  await page.goto('/app/suporte')
  await aceitarCookies(page)
  await poisonCustomers(page)
  await page.getByRole('link', { name: 'Clientes' }).first().click()
  await expect(page.getByRole('heading', { name: 'Não deu para abrir esta tela' })).toBeVisible()

  await page.getByRole('button', { name: 'Avisar o suporte' }).click()
  await expect(page.getByText('Aviso enviado')).toBeVisible()
  expect((await ticketsOf(page))[0]!.messages[0]!.body).toContain('Tela: /app/clientes\n')
})

test('sem resposta do servidor: diz que o aviso nao saiu, e tentar de novo funciona', async ({
  page,
}) => {
  await lojaNova(page.request)
  const code = await breakCustomers(page)

  await page.route('**/api/suporte/chamados', (route) => route.abort())
  await page.getByRole('button', { name: 'Avisar o suporte' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'O aviso não saiu' })).toBeVisible()
  expect(await codeOnScreen(page)).toBe(code)
  expect(await ticketsOf(page)).toHaveLength(0)

  await page.unroute('**/api/suporte/chamados')
  await page.getByRole('button', { name: 'Avisar o suporte' }).click()
  await expect(page.getByText('Aviso enviado')).toBeVisible()
  expect(await ticketsOf(page)).toHaveLength(1)

  await page.unroute(/\/api\/clientes\?/)
  await page.getByRole('button', { name: 'Tentar de novo' }).click()
  await expect(page.getByRole('searchbox', { name: 'Buscar cliente' })).toBeVisible()
})

test('no login: mostra o codigo e o caminho de quem ainda nao entrou', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.route('**/api/session', (route) =>
    route.fulfill({ status: 500, json: { error: { code: 'X', message: { [NAME]: CPF } } } }),
  )
  await page.goto('/login')
  await aceitarCookies(page)
  await page.locator('input').first().fill('maria@exemplo.test')
  await page.locator('input[type="password"]').fill('Senha-e2e-forte-123')
  await page.keyboard.press('Enter')

  await expect(page.getByRole('heading', { name: 'Algo deu errado do nosso lado' })).toBeFocused()
  const code = await codeOnScreen(page)
  await expect(page.getByRole('link', { name: 'entre para falar com o suporte' })).toHaveAttribute(
    'href',
    '/login',
  )
  await page.getByRole('button', { name: 'Copiar código' }).click()
  await expect(page.getByText('Código copiado.')).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(code)

  await page.getByRole('button', { name: 'Avisar o suporte' }).click()
  await expect(
    page.getByRole('status').filter({ hasText: 'O aviso não saiu, porque você não está' }),
  ).toBeVisible()
  expect(await violationsOf(page)).toEqual([])
})

for (const colorScheme of ['light', 'dark'] as const) {
  test(`o layout raiz quebrou: a tela funciona sem ele, ${colorScheme}`, async ({ page }) => {
    await lojaNova(page.request)
    await page.emulateMedia({ colorScheme })
    /* O aviso de cookies mora no layout raiz e mede o proprio tamanho. */
    await page.addInitScript(() => {
      if (sessionStorage.getItem('healthy') !== null) return
      window.ResizeObserver = class {
        constructor() {
          throw new Error('sem ResizeObserver')
        }
      } as unknown as typeof ResizeObserver
    })
    await page.goto('/politica-de-cookies')

    await expect(page.getByRole('heading', { name: 'Algo deu errado do nosso lado' })).toBeFocused()
    await expect(page).toHaveTitle('Algo deu errado')
    await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR')
    const code = await codeOnScreen(page)
    expect(await violationsOf(page)).toEqual([])

    await page.getByRole('button', { name: 'Avisar o suporte' }).click()
    await expect(page.getByText('Aviso enviado')).toBeVisible()
    expect((await ticketsOf(page))[0]!.messages[0]!.body).toContain(
      `Código do erro: ${code}\nTela: /politica-de-cookies\n`,
    )

    await page.evaluate(() => sessionStorage.setItem('healthy', '1'))
    await page.getByRole('button', { name: 'Tentar de novo' }).click()
    await expect(page.getByRole('heading', { name: 'Algo deu errado do nosso lado' })).toHaveCount(
      0,
    )
  })
}

for (const { name, width, theme } of [
  { name: 'no computador, tema escuro', width: 1366, theme: 'dark' },
  { name: 'no celular, tema claro', width: 390, theme: 'light' },
]) {
  test(`a tela de erro do painel passa na WCAG AA ${name}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 860 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.addInitScript((t) => {
      localStorage.setItem('nr:tema-painel', t)
      localStorage.setItem('nr:tutorial-visto', '1')
    }, theme)
    await lojaNova(page.request)
    await breakCustomers(page)
    await page.getByRole('button', { name: 'Avisar o suporte' }).click()
    await expect(page.getByText('Aviso enviado')).toBeVisible()

    expect(await violationsOf(page)).toEqual([])
    const main = page.getByRole('main')
    for (const button of await main.getByRole('button').all()) {
      expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    }
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    )
    expect(overflow).toBeLessThanOrEqual(1)
  })
}
