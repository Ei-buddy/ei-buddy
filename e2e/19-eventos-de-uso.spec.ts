import { expect, test, type Page } from '@playwright/test'
import {
  startFakePostHog,
  type FakePostHog,
} from '../packages/usage-events/src/test-support/fake-posthog'
import {
  A1_MODERNO_ATE_2099,
  SENHA_DOS_CERTIFICADOS_DE_TESTE,
} from '../apps/api/src/certificados-de-teste'
import { aceitarCookies, clienteNovo, cnpjNovo, lojaNova, produtoNovo } from './apoio'
import { POSTHOG_PORT } from './posthog-falso'

/**
 * Fluxo 19 — o que a tela conta como uso, do clique ao PostHog falso (NR-413, spec 014).
 *
 * Localmente a api e o worker precisam subir com as variaveis de `posthog-falso.ts`, e
 * este teste com `E2E_POSTHOG_PORT`.
 */
test.skip(!process.env.CI && !process.env.E2E_POSTHOG_PORT, 'a api local nao aponta para o falso')

let posthog: FakePostHog

test.beforeAll(async () => {
  posthog = await startFakePostHog({ port: POSTHOG_PORT })
})
test.afterAll(() => posthog.stop())

/** Em ordem de acontecimento. O site manda a cada 10 s, e a api a cada 5 s. */
async function eventsOf(
  companyId: string,
  last: string,
): Promise<{ event: string; screen: unknown }[]> {
  const mine = () => posthog.events.filter(({ distinct_id }) => distinct_id === companyId)
  await expect.poll(() => mine().map(({ event }) => event), { timeout: 40_000 }).toContain(last)
  return mine()
    .toSorted((a, b) => a.timestamp.localeCompare(b.timestamp))
    .map(({ event, properties }) => ({ event, screen: properties['screen'] }))
}

const companyOf = async (page: Page): Promise<string> =>
  ((await (await page.request.get('/api/empresa')).json()) as { id: string }).id

const actionsIn = (events: { event: string }[]): string[] =>
  events.map(({ event }) => event).filter((event) => event !== 'screen_viewed')

async function startSale(page: Page, product: string): Promise<void> {
  await page.goto('/app/vendas/nova')
  await page.getByRole('button', { name: /Seguir sem identificar/ }).click()
  await page.getByRole('button', { name: new RegExp(product) }).click()
}

test('da conta criada a primeira venda, com uma venda abandonada no meio', async ({ page }) => {
  test.setTimeout(150_000)
  const cnpj = cnpjNovo()
  const startedAt = new Date().toISOString()
  const hosts = new Set<string>()
  const relayed: number[] = []
  page.context().on('response', (response) => {
    if (new URL(response.url()).pathname.startsWith('/api/uso')) relayed.push(response.status())
  })
  page.context().on('request', (request) => hosts.add(new URL(request.url()).host))

  await page.goto('/criar-conta')
  await aceitarCookies(page)
  await page.getByLabel('Nome completo').fill('Dona Medida')
  await page.getByLabel('E-mail').fill(`e2e-${cnpj}@teste.local`)
  await page.getByLabel('Razão social da empresa').fill('Mercearia Medida LTDA')
  await page.getByLabel('CNPJ').fill(cnpj)
  await page.getByLabel('Telefone / WhatsApp').fill(`419${cnpj.slice(0, 8)}`)
  await page.getByLabel('Senha', { exact: true }).fill('Senha-e2e-forte-123')
  await page.getByLabel('Confirmar senha').fill('Senha-e2e-forte-123')
  await page.getByRole('button', { name: 'Continuar', exact: true }).click()
  await page.getByRole('button', { name: 'Continuar sem cupom' }).click()
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: 'Criar conta' }).click()
  await expect(page.getByRole('heading', { name: 'Conta criada' })).toBeVisible()
  const companyId = await companyOf(page)
  await produtoNovo(page.request, { description: 'Arroz Medido', salePriceCents: 2_891, stock: 9 })

  await page.goto('/app')
  await page.getByRole('dialog').getByRole('button', { name: 'Pular', exact: true }).click()

  /* Mais uma unidade do mesmo produto nao e outro item, e quem conclui nao abandona. */
  await startSale(page, 'Arroz Medido')
  await page
    .getByRole('button', { name: /Arroz Medido/ })
    .first()
    .click()
  await page.getByRole('button', { name: /^Finalizar/ }).click()
  await page.getByRole('button', { name: 'Confirmar recebimento em Dinheiro' }).click()
  await page.getByRole('button', { name: 'Fechar venda' }).click()
  await expect(page.getByRole('heading', { name: 'Documentos fiscais' })).toBeVisible()

  /* Esta sai da tela pelo menu; a outra fecha a aba. */
  await startSale(page, 'Arroz Medido')
  await page.getByRole('link', { name: 'Sair do PDV' }).click()
  await page.waitForURL('**/app/vendas')
  await startSale(page, 'Arroz Medido')
  await page.close({ runBeforeUnload: true })

  await expect
    .poll(
      () =>
        posthog.events.filter((e) => e.distinct_id === companyId && e.event === 'sale_abandoned')
          .length,
      { timeout: 40_000 },
    )
    .toBe(2)
  const events = await eventsOf(companyId, 'sale_completed')
  expect(actionsIn(events)).toEqual([
    'signup_completed',
    'product_created',
    'tutorial_skipped',
    'sale_started',
    'sale_item_added',
    'sale_payment_chosen',
    'sale_completed',
    'sale_started',
    'sale_item_added',
    'sale_abandoned',
    'sale_started',
    'sale_item_added',
    'sale_abandoned',
  ])
  expect(events.filter(({ event }) => event === 'sale_abandoned')).toEqual([
    { event: 'sale_abandoned', screen: '/app/vendas/nova' },
    { event: 'sale_abandoned', screen: '/app/vendas/nova' },
  ])
  const screens = events.filter(({ event }) => event === 'screen_viewed')
  expect(screens.map(({ screen }) => screen)).toEqual([
    '/app',
    '/app/vendas/nova',
    '/app/vendas/nova',
    '/app/vendas',
    '/app/vendas/nova',
  ])

  /* O cadastro iniciado nao tem loja: um, e so um. Os de antes deste teste esperavam na
     memoria da api, com o PostHog fora do ar. */
  const started = posthog.events.filter(
    ({ event, timestamp }) => event === 'signup_started' && timestamp >= startedAt,
  )
  expect(started).toHaveLength(1)
  expect(started[0]!.distinct_id).not.toBe(companyId)

  const everything = posthog.requests.join('\n')
  for (const personal of ['Medid', cnpj, 'teste.local', '2891', '28,91']) {
    expect(everything).not.toContain(personal)
  }
  expect(relayed).not.toHaveLength(0)
  expect(relayed.every((status) => status === 204)).toBe(true)
  expect([...hosts]).toEqual([new URL(test.info().project.use.baseURL!).host])
})

test('cobranca, Buddy, erro e chamado', async ({ page }) => {
  test.setTimeout(120_000)
  await page.addInitScript(() => localStorage.setItem('nr:tutorial-visto', '1'))
  await lojaNova(page.request)
  const companyId = await companyOf(page)
  const customer = await clienteNovo(page.request, 'Joana Medida')
  await page.request.post('/api/contas-a-receber', {
    data: {
      description: 'Fiado',
      amountCents: 5_000,
      dueDate: '2027-03-10',
      customerId: customer.id,
    },
  })

  await page.goto('/app/financeiro/contas-a-receber')
  await aceitarCookies(page)
  await page.getByRole('button', { name: 'Cobrar' }).first().click()
  await expect(page.getByRole('dialog', { name: 'Cobrar Joana Medida' })).toBeVisible()

  await page.goto('/app/assistente-ia')
  await expect(page.getByRole('textbox').first()).toBeVisible()

  /* Quebra como no fluxo 17: a resposta da busca traz um nome que a tela nao desenha. */
  await page.goto('/app/clientes')
  await expect(page.getByText('Joana Medida').first()).toBeVisible()
  const fields = ['zipCode', 'street', 'number', 'district', 'city', 'state']
  const address = Object.fromEntries(fields.map((field) => [field, null]))
  const broken = { id: customer.id, name: { quebra: '1' }, document: '1', phone: '1', address }
  await page.route(/\/api\/clientes\?/, (route) =>
    route.fulfill({ json: { customers: [broken], total: 1, page: 1, pageSize: 24 } }),
  )
  await page.getByRole('searchbox', { name: 'Buscar cliente' }).fill('texto digitado')
  await expect(page.getByRole('heading', { name: 'Não deu para abrir esta tela' })).toBeVisible()
  await page.getByRole('button', { name: 'Avisar o suporte' }).click()
  await expect(page.getByText('Aviso enviado')).toBeVisible()

  const events = await eventsOf(companyId, 'error_ticket_opened')
  expect(actionsIn(events)).toEqual([
    'signup_completed',
    'charge_started',
    'buddy_opened',
    'error_screen_viewed',
    'error_ticket_opened',
  ])
  expect(events.at(-1)).toMatchObject({ screen: '/app/clientes' })
  expect(posthog.requests.join('\n')).not.toMatch(/Joana|Fiado|quebra|digitado/)
})

test('a nota recusada, corrigida e autorizada: uma vez cada, mesmo pedida duas vezes', async ({
  page,
}) => {
  test.setTimeout(150_000)
  const { request } = page
  await lojaNova(request)
  await request.put('/api/empresa/credenciais-fiscais', {
    data: {
      certificateBase64: A1_MODERNO_ATE_2099,
      certificatePassword: SENHA_DOS_CERTIFICADOS_DE_TESTE,
    },
  })
  const companyId = await companyOf(page)
  const fiscal = { ncm: '33059000', cfop: '6102', taxSituationCode: '102' }
  const product = await produtoNovo(request, {
    description: 'Pomada Medida',
    salePriceCents: 4_000,
    stock: 9,
    ...fiscal,
  })
  const sold = await request.post('/api/vendas', {
    headers: { 'idempotency-key': crypto.randomUUID() },
    data: {
      items: [{ productId: product.id, quantity: 1, unitPriceCents: 4_000 }],
      payments: [{ method: 'cash', amountCents: 4_000 }],
    },
  })
  const { sale } = (await sold.json()) as { sale: { id: string } }
  const ask = () => request.post(`/api/vendas/${sale.id}/nota`)

  await ask()
  await eventsOf(companyId, 'invoice_rejected')
  await request.patch(`/api/produtos/${product.id}`, { data: { cfop: '5102' } })
  /* So aqui em dobro: depois de uma recusa, outro pedido e outra tentativa de verdade. */
  await Promise.all([ask(), ask()])

  expect(actionsIn(await eventsOf(companyId, 'invoice_authorized'))).toEqual([
    'signup_completed',
    'product_created',
    'sale_completed',
    'invoice_requested',
    'invoice_rejected',
    'invoice_corrected',
    'invoice_authorized',
  ])
})

test('sem conseguir enviar, a lojista vende do mesmo jeito e nao ve nada', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('nr:tutorial-visto', '1'))
  let refused = 0
  await page.route('**/api/uso', (route) => {
    refused += 1
    return route.abort()
  })
  const pageErrors: Error[] = []
  page.on('pageerror', (error) => pageErrors.push(error))
  await lojaNova(page.request)
  await produtoNovo(page.request, { description: 'Feijao Medido', salePriceCents: 990, stock: 9 })

  await startSale(page, 'Feijao Medido')
  await aceitarCookies(page)
  await expect.poll(() => refused, { timeout: 20_000 }).toBeGreaterThan(0)
  await page.getByRole('button', { name: /^Finalizar/ }).click()
  await page.getByRole('button', { name: 'Confirmar recebimento em Dinheiro' }).click()
  await page.getByRole('button', { name: 'Fechar venda' }).click()
  await expect(page.getByRole('heading', { name: 'Documentos fiscais' })).toBeVisible()
  expect(pageErrors).toEqual([])
})
