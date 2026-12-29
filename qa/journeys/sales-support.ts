import type { Locator, Page, Request } from '@playwright/test'
import { aceitarCookies, cnpjNovo, esperaDoLimite } from '../../e2e/apoio'
import { expect } from '../campaign'
import { query } from '../database'

/**
 * O que as jornadas de venda usam em comum: o cadastro e o balcao pela tela, a
 * internet ruim e o que ficou gravado. Nao e `*.spec.ts` para o Playwright nao
 * rodar como teste.
 */
export const SECRET = 'Senha-e2e-forte-123'

export const money = (cents: number): RegExp =>
  new RegExp(
    `R\\$\\s${Math.floor(cents / 100).toLocaleString('pt-BR')},${String(cents % 100).padStart(2, '0')}`,
  )

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')

/* -------------------------------------------------------------------------- */
/* Cadastro pela tela                                                         */
/* -------------------------------------------------------------------------- */

export type Owner = {
  name: string
  email: string
  legalName: string
  cnpj: string
  phone: string
}

export function newOwner(): Owner {
  const cnpj = cnpjNovo()
  return {
    name: 'Dona Campanha',
    email: `qa-${cnpj}@teste.local`,
    legalName: 'Mercearia Campanha LTDA',
    cnpj,
    phone: `419${cnpj.slice(0, 8)}`,
  }
}

export async function fillAccountData(page: Page, owner: Owner): Promise<void> {
  await page.getByLabel('Nome completo').fill(owner.name)
  await page.getByLabel('E-mail').first().fill(owner.email)
  await page.getByLabel('Razão social da empresa').fill(owner.legalName)
  await page.getByLabel('CNPJ').first().fill(owner.cnpj)
  await page.getByLabel('Telefone / WhatsApp').fill(owner.phone)
  await page.getByLabel('Senha', { exact: true }).fill(SECRET)
  await page.getByLabel('Confirmar senha').fill(SECRET)
}

export async function advanceToTerms(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Continuar', exact: true }).click()
  await page.getByRole('button', { name: 'Continuar sem cupom' }).click()
  await page.getByRole('checkbox').check()
}

export async function openTerms(page: Page, owner: Owner): Promise<void> {
  await page.goto('/criar-conta')
  await aceitarCookies(page)
  await fillAccountData(page, owner)
  await advanceToTerms(page)
}

export const accountCreated = (page: Page) => page.getByRole('heading', { name: 'Conta criada' })

export const formAlert = (page: Page) =>
  page.locator('[role="alert"]').filter({ hasText: /\S/u }).first()

/**
 * Manda o cadastro e espera a resposta na tela. O cadastro tem limite de dez por
 * minuto, e a campanha cadastra mais que isso: no 429, espera o que a tela manda
 * e repete, como a pessoa faria. Devolve quantas vezes mandou.
 */
export async function submitAccount(
  page: Page,
  send: () => Promise<void> = () => page.getByRole('button', { name: 'Criar conta' }).click(),
): Promise<number> {
  for (let attempts = 1; ; attempts++) {
    await send()
    await expect(accountCreated(page).or(formAlert(page))).toBeVisible({ timeout: 30_000 })
    if (await accountCreated(page).isVisible()) return attempts
    const message = await formAlert(page).innerText()
    if (attempts > 1 || !message.includes('Muitas requisições')) return attempts
    await new Promise((resolve) => setTimeout(resolve, esperaDoLimite(message) * 1000))
  }
}

export const accountsOf = (owner: Owner) =>
  query<{ companies: number; users: number }>(
    `select (select count(*)::int from companies where cnpj = $1) as companies,
            (select count(*)::int from users where lower(email) = $2) as users`,
    [owner.cnpj, owner.email],
  )

/* -------------------------------------------------------------------------- */
/* Balcao                                                                     */
/* -------------------------------------------------------------------------- */

export async function openCounter(page: Page): Promise<void> {
  await page.goto('/app/vendas/nova')
  await aceitarCookies(page)
  await page.getByRole('button', { name: /Seguir sem identificar/u }).click()
}

export const productCard = (page: Page, description: string) =>
  page.getByRole('button', { name: new RegExp(`^${escaped(description)}`, 'u') })

/** No celular o carrinho e uma gaveta, aberta pela barra de baixo. */
export async function openCart(page: Page, isMobile: boolean): Promise<void> {
  if (isMobile) await page.getByRole('button', { name: /Ver carrinho/u }).click()
}

export async function closeCart(page: Page, isMobile: boolean): Promise<void> {
  if (isMobile) await page.getByRole('button', { name: 'Fechar carrinho' }).click()
}

export const checkout = (page: Page, totalCents: number) =>
  page.getByRole('button', {
    name: new RegExp(`^Finalizar · ${money(totalCents).source}$`, 'u'),
  })

export type PaymentLabel = 'Dinheiro' | 'Pix' | 'Débito' | 'Crédito'

export async function pay(page: Page, method: PaymentLabel, value?: string): Promise<void> {
  await page.getByRole('button', { name: new RegExp(`^${method}`, 'u') }).click()
  if (value !== undefined) await page.getByLabel(/^Valor/u).fill(value)
  await page.getByRole('button', { name: `Confirmar recebimento em ${method}` }).click()
}

export const closeButton = (page: Page) => page.getByRole('button', { name: 'Fechar venda' })

export const saleClosed = (page: Page) => page.getByRole('heading', { name: 'Documentos fiscais' })

export async function closeSale(page: Page): Promise<void> {
  await closeButton(page).click()
  await expect(saleClosed(page)).toBeVisible()
}

/** Um produto no carrinho e a tela de pagamento aberta. */
export async function reachPayment(
  page: Page,
  isMobile: boolean,
  description: string,
  totalCents: number,
): Promise<void> {
  await openCounter(page)
  await productCard(page, description).click()
  await openCart(page, isMobile)
  await checkout(page, totalCents).click()
  await expect(page.getByRole('heading', { name: 'Como o cliente vai pagar' })).toBeVisible()
}

export async function pickCustomer(page: Page, name: string): Promise<void> {
  await page.goto('/app/vendas/nova')
  await aceitarCookies(page)
  await page.getByRole('button', { name: new RegExp(name, 'u') }).click()
}

/** Da tela de pagamento ate o lancamento no fiado. */
export async function toWallet(page: Page): Promise<void> {
  await page.getByRole('button', { name: /^Fiado/u }).click()
  await page.getByRole('button', { name: 'Lançar no fiado' }).click()
}

/* -------------------------------------------------------------------------- */
/* Internet ruim e sessao                                                     */
/* -------------------------------------------------------------------------- */

const isPostTo = (request: Request, path: string): boolean =>
  request.method() === 'POST' && new URL(request.url()).pathname === path

/**
 * Segura os pedidos de gravacao ate o teste soltar: a internet lenta sem
 * relogio. `sent` conta quantos a tela mandou.
 */
export async function holdPosts(page: Page, path: string) {
  let release = () => {}
  const released = new Promise<void>((resolve) => (release = resolve))
  let sent = 0
  await page.route(
    (url) => url.pathname === path,
    async (route) => {
      if (!isPostTo(route.request(), path)) return route.fallback()
      sent++
      await released
      await route.continue()
    },
  )
  return { sent: () => sent, release }
}

/** O servidor processa o proximo pedido, e a resposta se perde no caminho. */
export async function loseNextResponse(page: Page, path: string): Promise<void> {
  let isLost = false
  await page.route(
    (url) => url.pathname === path,
    async (route) => {
      if (isLost || !isPostTo(route.request(), path)) return route.fallback()
      isLost = true
      await route.fetch()
      await route.abort('connectionfailed')
    },
  )
}

export function countPosts(page: Page, path: string): () => number {
  let sent = 0
  page.on('request', (request) => {
    if (isPostTo(request, path)) sent++
  })
  return () => sent
}

/* O cookie vence junto com a sessao do servidor, e o navegador o descarta. */
export const expireSession = (page: Page): Promise<void> =>
  page.context().clearCookies({ name: 'nr_session' })

/** Entra em outra aba, sem tocar na que esta aberta. */
export async function logInAnotherTab(page: Page, email: string): Promise<void> {
  const tab = await page.context().newPage()
  await tab.goto('/login')
  await tab.getByLabel('E-mail ou telefone').fill(email)
  await tab.getByLabel('Senha', { exact: true }).fill(SECRET)
  await tab.getByRole('button', { name: 'Entrar' }).click()
  await tab.waitForURL('**/app', { timeout: 30_000 })
  await tab.close()
}

/** A janela que abre por cima da tela quando a sessao vence. */
export const sessionExpiredDialog = (page: Page): Locator =>
  page.getByRole('dialog', { name: 'Sua sessão venceu' })

/** Entra de novo por essa janela, sem sair da tela. */
export async function logInOverScreen(page: Page, email: string): Promise<void> {
  const dialog = sessionExpiredDialog(page)
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('E-mail ou telefone').fill(email)
  await dialog.getByLabel('Senha').fill(SECRET)
  await dialog.getByRole('button', { name: 'Entrar' }).click()
  await expect(dialog).toBeHidden()
}

/* -------------------------------------------------------------------------- */
/* O que ficou gravado                                                        */
/* -------------------------------------------------------------------------- */

export type StoredSale = { number: number; gross: number; discount: number; change: number }

export const salesOf = (cnpj: string) =>
  query<StoredSale>(
    `select s.number::int as number, s.gross_amount_cents::int as gross,
            s.discount_cents::int as discount, s.change_cents::int as change
       from sales s join companies c on c.id = s.company_id
      where c.cnpj = $1 order by s.number`,
    [cnpj],
  )

export const paymentsOf = (cnpj: string) =>
  query<{ sale: number; method: string; amount: number; installments: number | null }>(
    `select s.number::int as sale, p.method, p.amount_cents::int as amount, p.installments
       from payments p join sales s on s.id = p.sale_id
       join companies c on c.id = s.company_id
      where c.cnpj = $1 order by s.number, p.method, p.amount_cents`,
    [cnpj],
  )

export const itemsOf = (cnpj: string) =>
  query<{ sale: number; product: string; quantity: number }>(
    `select s.number::int as sale, i.description as product, i.quantity
       from sale_items i join sales s on s.id = i.sale_id
       join companies c on c.id = s.company_id
      where c.cnpj = $1 order by s.number, i.description`,
    [cnpj],
  )

export const receivablesOf = (cnpj: string) =>
  query<{ amount: number; net: number; status: string }>(
    `select r.amount_cents::int as amount, r.net_amount_cents::int as net, r.status
       from receivables r join companies c on c.id = r.company_id
      where c.cnpj = $1 order by r.due_date, r.installment_number, r.amount_cents`,
    [cnpj],
  )

export async function stockOf(cnpj: string, description: string): Promise<number | undefined> {
  const [row] = await query<{ stock: number }>(
    `select p.stock from products p join companies c on c.id = p.company_id
      where c.cnpj = $1 and p.description = $2`,
    [cnpj, description],
  )
  return row?.stock
}

/** Nada pela metade: venda, itens, pagamentos, recebiveis e baixa de estoque. */
export async function writtenBySales(cnpj: string) {
  const [row] = await query<{
    sales: number
    items: number
    payments: number
    receivables: number
    movements: number
  }>(
    `select (select count(*)::int from sales where company_id = c.id) as sales,
            (select count(*)::int from sale_items where company_id = c.id) as items,
            (select count(*)::int from payments where company_id = c.id) as payments,
            (select count(*)::int from receivables where company_id = c.id) as receivables,
            (select count(*)::int from inventory_movements
              where company_id = c.id and sale_id is not null) as movements
       from companies c where c.cnpj = $1`,
    [cnpj],
  )
  return row
}

export const NOTHING_SOLD = { sales: 0, items: 0, payments: 0, receivables: 0, movements: 0 }
