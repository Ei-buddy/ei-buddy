import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { aceitarCookies, lojaNova } from './apoio'

/**
 * Endereco que nao existe — NR-308.
 *
 * Sem paginas nossas, o Next mostrava a dele: em ingles, em branco e sem nenhum
 * caminho de volta. E a tela de quem abre um link antigo ou digita errado.
 */
test('fora do painel: a pagina e nossa, em portugues, e tem saida', async ({ page }) => {
  const r = await page.goto('/pagina-que-nao-existe')
  expect(r?.status()).toBe(404)
  await expect(page.getByRole('heading', { name: 'Página não encontrada' })).toBeVisible()
  await expect(page.getByText('This page could not be found')).toHaveCount(0)

  await aceitarCookies(page)
  await page.getByRole('link', { name: 'Ir para o início' }).click()
  await expect(page).toHaveURL(/\/$/)
})

test('no painel: o menu continua ali, para endereco errado e para venda que nao e da loja', async ({
  page,
}) => {
  await lojaNova(page.request)

  for (const endereco of ['/app/nao-existe', `/app/vendas/${randomUUID()}`]) {
    const r = await page.goto(endereco)
    expect(r?.status(), endereco).toBe(404)
    await expect(page.getByRole('heading', { name: 'Página não encontrada' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Clientes' }).first()).toBeVisible()
  }

  await aceitarCookies(page)
  await page.getByRole('link', { name: 'Ir para a tela principal' }).click()
  await expect(page.getByText('Vendas na semana')).toBeVisible()
})

test('no painel, a pagina respeita o tema claro de quem o escolheu (NR-313)', async ({ page }) => {
  await lojaNova(page.request)
  await page.addInitScript(() => localStorage.setItem('nr:tema-painel', 'light'))

  await page.goto('/app/nao-existe')
  await expect(page.getByRole('heading', { name: 'Página não encontrada' })).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
})
