import {
  A1_MODERNO_ATE_2099,
  SENHA_DOS_CERTIFICADOS_DE_TESTE,
} from '../../apps/api/src/certificados-de-teste'
import {
  aceitarCookies,
  clienteNovo,
  cpfNovo,
  eanNovo,
  lojaNova,
  produtoNovo,
} from '../../e2e/apoio'
import {
  connectProviderFaults,
  type ProviderFaultsControl,
} from '@na-regua/provider-faults/control'
import type { APIRequestContext, Locator, Page } from '@playwright/test'
import { checkAccessibility } from '../accessibility'
import { cell, expect, test } from '../campaign'
import { query } from '../database'
import {
  HIDDEN_MENU,
  HIDDEN_PANELS,
  NOTHING_SOLD,
  checkout,
  closeButton,
  closeSale,
  countPosts,
  expireSession,
  holdPosts,
  itemsOf,
  logInAnotherTab,
  loseNextResponse,
  money,
  openCart,
  openCounter,
  pay,
  paymentsOf,
  pickCustomer,
  productCard,
  reachPayment,
  receivablesOf,
  saleClosed,
  salesOf,
  stockOf,
  toWallet,
  writtenBySales,
} from './sales-support'

/**
 * A venda do dia a dia — NR-424: codigo de barras, desconto, formas de
 * pagamento e estoque. Cada caso cria a propria loja pela api.
 */
const COFFEE = 'Cafe Campanha 500g'
const BEANS = 'Feijao Campanha 1kg'

type ProductSeed = {
  description?: string
  price?: number
  stock?: number
  barcode?: string
}

const addProduct = (request: APIRequestContext, seed: ProductSeed = {}) =>
  produtoNovo(request, {
    description: seed.description ?? COFFEE,
    salePriceCents: seed.price ?? 1000,
    stock: seed.stock ?? 10,
    ...(seed.barcode === undefined ? {} : { barcode: seed.barcode }),
  })

async function store(page: Page, seed: ProductSeed = {}): Promise<{ cnpj: string; id: string }> {
  const { cnpj } = await lojaNova(page.request)
  const { id } = await addProduct(page.request, seed)
  return { cnpj, id }
}

async function customerWithLimit(request: APIRequestContext, name: string, limitCents: number) {
  const { id } = await clienteNovo(request, name)
  const saved = await request.patch(`/api/clientes/${id}`, {
    data: { walletLimitCents: limitCents },
  })
  expect(saved.ok(), await saved.text()).toBe(true)
  return { id }
}

/** O leitor sem camera: a digitacao do codigo. */
async function scan(page: Page, code: string): Promise<void> {
  await page.getByRole('button', { name: 'Ler código' }).click()
  await page.getByLabel('Digitar o código').fill(code)
  await page.getByLabel('Digitar o código').press('Enter')
}

const quantityOf = (page: Page, description: string) =>
  page.getByLabel(`Quantidade de ${description}`)

async function cartToPayment(page: Page, isMobile: boolean, totalCents: number): Promise<void> {
  await openCart(page, isMobile)
  await checkout(page, totalCents).click()
  await expect(page.getByRole('heading', { name: 'Como o cliente vai pagar' })).toBeVisible()
}

const walletOf = (cnpj: string) =>
  query<{ balance: number }>(
    `select cu.wallet_balance_cents::int as balance from customers cu
       join companies c on c.id = cu.company_id where c.cnpj = $1 order by cu.name`,
    [cnpj],
  )

const customersOf = (cnpj: string) =>
  query<{ name: string; phone: string }>(
    `select cu.name, cu.phone from customers cu
       join companies c on c.id = cu.company_id where c.cnpj = $1 order by cu.name`,
    [cnpj],
  )

/* -------------------------------------------------------------------------- */
/* Caminho feliz                                                              */
/* -------------------------------------------------------------------------- */

test(
  'bipa o mesmo produto duas vezes e recebe em dinheiro com troco',
  cell({ journey: 'pdv', condition: 'caminho-feliz', known: HIDDEN_PANELS }),
  async ({ page, isMobile }) => {
    const ean = eanNovo()
    const { cnpj } = await store(page, { barcode: ean })
    await openCounter(page)

    await page.getByRole('button', { name: 'Ler código' }).click()
    await expect(page.getByLabel('Digitar o código')).toBeVisible()
    await checkAccessibility(page, 'leitor de código')
    await page.getByLabel('Digitar o código').fill(ean)
    await page.getByLabel('Digitar o código').press('Enter')
    await expect(page.getByText(`${COFFEE} adicionado.`)).toBeVisible()
    await scan(page, ean)
    await openCart(page, isMobile)
    await expect(quantityOf(page, COFFEE)).toHaveValue('2')

    await checkout(page, 2000).click()
    await pay(page, 'Dinheiro', '50')
    await expect(page.getByText(/Troco: R\$\s30,00/u)).toBeVisible()
    await checkAccessibility(page, 'pagamento com troco')
    await closeSale(page)

    expect(await salesOf(cnpj)).toEqual([{ number: 1, gross: 2000, discount: 0, change: 3000 }])
    expect(await paymentsOf(cnpj)).toEqual([
      { sale: 1, method: 'cash', amount: 2000, installments: null },
    ])
    expect(await itemsOf(cnpj)).toEqual([{ sale: 1, product: COFFEE, quantity: 2 }])
    expect(await stockOf(cnpj, COFFEE)).toBe(8)
  },
)

test(
  'desconto percentual e credito em 3x gravam os centavos certos',
  cell({ journey: 'pdv', condition: 'caminho-feliz', known: [HIDDEN_MENU] }),
  async ({ page, isMobile }) => {
    const { cnpj } = await store(page, { price: 3333 })
    await openCounter(page)
    await productCard(page, COFFEE).click()
    await openCart(page, isMobile)

    await page.getByRole('button', { name: 'Dar desconto' }).click()
    await page.getByLabel('Percentual (%)').fill('10')
    await checkAccessibility(page, 'desconto')
    await page.getByRole('button', { name: 'Aplicar' }).click()
    await checkout(page, 3000).click()

    await page.getByRole('button', { name: /^Crédito/u }).click()
    await page.getByLabel('Parcelas').selectOption('3')
    await checkAccessibility(page, 'pagamento no crédito')
    await page.getByRole('button', { name: 'Confirmar recebimento em Crédito' }).click()
    await closeSale(page)

    expect(await salesOf(cnpj)).toEqual([{ number: 1, gross: 3333, discount: 333, change: 0 }])
    expect(await paymentsOf(cnpj)).toEqual([
      { sale: 1, method: 'credit', amount: 3000, installments: 3 },
    ])
    const parcels = await receivablesOf(cnpj)
    expect(parcels).toHaveLength(3)
    expect(parcels.map((p) => p.amount)).toEqual([1000, 1000, 1000])
    expect(parcels.every((p) => p.status !== 'settled' && p.net <= p.amount)).toBe(true)
    expect(await stockOf(cnpj, COFFEE)).toBe(9)
  },
)

test(
  'cliente cadastrado no balcao paga parte no Pix e parte no debito',
  cell({ journey: 'pdv', condition: 'caminho-feliz', known: [HIDDEN_MENU] }),
  async ({ page, isMobile }) => {
    const { cnpj } = await store(page, { price: 2500 })
    await page.goto('/app/vendas/nova')
    await aceitarCookies(page)
    await checkAccessibility(page, 'escolha do cliente')
    await page.getByRole('button', { name: 'Cadastrar novo' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Nome').fill('Marta Campanha')
    await dialog.getByLabel('Celular com DDD').fill('41988776655')
    await checkAccessibility(page, 'cadastro rápido de cliente')
    await dialog.getByRole('button', { name: 'Cadastrar e continuar' }).click()

    await productCard(page, COFFEE).click()
    await cartToPayment(page, isMobile, 2500)
    await pay(page, 'Pix', '10')
    await pay(page, 'Débito')
    await checkAccessibility(page, 'pagamento dividido')
    await closeSale(page)

    expect(await paymentsOf(cnpj)).toEqual([
      { sale: 1, method: 'debit', amount: 1500, installments: null },
      { sale: 1, method: 'pix', amount: 1000, installments: null },
    ])
    expect(
      await query(
        `select cu.name from sales s join customers cu on cu.id = s.customer_id
           join companies c on c.id = s.company_id where c.cnpj = $1`,
        [cnpj],
      ),
    ).toEqual([{ name: 'Marta Campanha' }])
  },
)

test(
  'venda no fiado deixa o titulo em aberto e soma no saldo do cliente',
  cell({ journey: 'pdv', condition: 'caminho-feliz', known: [HIDDEN_MENU] }),
  async ({ page, isMobile }) => {
    const { cnpj } = await store(page, { price: 2500 })
    await customerWithLimit(page.request, 'Joana Fiado', 10_000)

    await pickCustomer(page, 'Joana Fiado')
    await productCard(page, COFFEE).click()
    await cartToPayment(page, isMobile, 2500)
    await toWallet(page)
    await checkAccessibility(page, 'pagamento no fiado')
    await closeSale(page)

    expect(await paymentsOf(cnpj)).toEqual([
      { sale: 1, method: 'wallet', amount: 2500, installments: null },
    ])
    expect(await receivablesOf(cnpj)).toEqual([{ amount: 2500, net: 2500, status: 'open' }])
    expect(await walletOf(cnpj)).toEqual([{ balance: 2500 }])
  },
)

/* -------------------------------------------------------------------------- */
/* Dado invalido                                                              */
/* -------------------------------------------------------------------------- */

test(
  'codigo fora do catalogo e desconto maior que a venda sao recusados com clareza',
  cell({ journey: 'pdv', condition: 'dado-invalido', known: [HIDDEN_MENU] }),
  async ({ page, isMobile }) => {
    const { cnpj } = await store(page)
    await openCounter(page)
    await productCard(page, COFFEE).click()

    await scan(page, '0000000000000')
    await expect(page.getByText('Código 0000000000000 não está no catálogo.')).toBeVisible()

    await openCart(page, isMobile)
    await page.getByRole('button', { name: 'Dar desconto' }).click()
    const apply = page.getByRole('button', { name: 'Aplicar' })
    await page.getByLabel('Percentual (%)').fill('150')
    await expect(page.getByText('O desconto não pode passar de 100%.')).toBeVisible()
    await expect(apply).toBeDisabled()
    await page.getByRole('button', { name: 'Valor fixo' }).click()
    await page.getByLabel('Valor (R$)').fill('99')
    await expect(page.getByText('O desconto não pode passar do subtotal.')).toBeVisible()
    await expect(apply).toBeDisabled()
    await expect(page.getByLabel('Valor (R$)')).toHaveValue('99')
    await page.getByLabel('Total a cobrar').fill('20')
    await expect(page.getByText(/precisa ficar entre/u)).toBeVisible()
    await expect(apply).toBeDisabled()
    await checkAccessibility(page, 'desconto recusado')
    await page.keyboard.press('Escape')

    await expect(quantityOf(page, COFFEE)).toHaveValue('1')
    await expect(checkout(page, 1000)).toBeEnabled()
    expect(await writtenBySales(cnpj)).toEqual(NOTHING_SOLD)
  },
)

test(
  'pagamento com um centavo a menos nao pode aparecer como completo',
  cell({
    journey: 'pdv',
    condition: 'dado-invalido',
    known: [{ triage: 'TRI-019', error: 'um centavo a menos não deveria liberar o fechamento' }],
  }),
  async ({ page, isMobile }) => {
    const { cnpj } = await store(page)
    await reachPayment(page, isMobile, COFFEE, 1000)

    await pay(page, 'Dinheiro', '9,99')
    await expect(page.getByText('Dinheiro: R$ 9,99 recebido.')).toBeVisible()
    await expect
      .soft(closeButton(page), 'um centavo a menos não deveria liberar o fechamento')
      .toBeDisabled({ timeout: 3_000 })

    /* O servidor recusa; o pagamento lancado continua na tela. */
    if (await closeButton(page).isEnabled()) {
      await closeButton(page).click()
      await expect(page.getByText(/Faltam? .*0,01/u)).toBeVisible()
      await expect(page.getByRole('button', { name: /^Corrigir Dinheiro/u })).toBeVisible()
    }
    expect(await writtenBySales(cnpj)).toEqual(NOTHING_SOLD)
    expect(await stockOf(cnpj, COFFEE)).toBe(10)
  },
)

test(
  'fiado acima do limite e recusado sem gravar nada pela metade',
  cell({ journey: 'pdv', condition: 'dado-invalido', known: [HIDDEN_MENU] }),
  async ({ page, isMobile }) => {
    const { cnpj } = await store(page, { price: 2500 })
    await customerWithLimit(page.request, 'Joana Fiado', 2000)

    await reachPayment(page, isMobile, COFFEE, 2500)
    await page.getByRole('button', { name: /^Fiado/u }).click()
    await page.getByRole('button', { name: 'Lançar no fiado' }).click()
    await expect(page.getByText(/Venda no fiado precisa de cliente/u)).toBeVisible()

    await pickCustomer(page, 'Joana Fiado')
    await productCard(page, COFFEE).click()
    await cartToPayment(page, isMobile, 2500)
    await toWallet(page)
    await closeButton(page).click()
    await expect(page.getByText(/Fiado acima do limite/u)).toBeVisible()
    await expect(page.getByRole('button', { name: /^Corrigir Fiado/u })).toBeVisible()
    await checkAccessibility(page, 'fiado recusado')

    expect(await writtenBySales(cnpj)).toEqual(NOTHING_SOLD)
    expect(await walletOf(cnpj)).toEqual([{ balance: 0 }])
    expect(await stockOf(cnpj, COFFEE)).toBe(10)
  },
)

test(
  'cadastro rapido com CPF errado diz o campo e nao apaga o que foi digitado',
  cell({ journey: 'pdv', condition: 'dado-invalido', known: [HIDDEN_MENU] }),
  async ({ page }) => {
    const { cnpj } = await store(page)
    await page.goto('/app/vendas/nova')
    await aceitarCookies(page)
    await page.getByRole('button', { name: 'Cadastrar novo' }).click()
    const dialog = page.getByRole('dialog')
    const save = dialog.getByRole('button', { name: 'Cadastrar e continuar' })

    await dialog.getByLabel('Nome').fill('Marta Campanha')
    await dialog.getByLabel('CPF (opcional)').fill('11111111111')
    await save.click()
    await expect(dialog.getByRole('alert')).toHaveText('CPF inválido.')
    await dialog.getByLabel('CPF (opcional)').fill(cpfNovo())
    await dialog.getByLabel('Celular com DDD').fill('4199')
    await save.click()
    await expect(dialog.getByRole('alert')).toHaveText('Informe o celular com DDD.')
    await expect(dialog.getByLabel('Nome')).toHaveValue('Marta Campanha')
    await expect(dialog.getByLabel('Celular com DDD')).toHaveValue('(41) 99')
    await checkAccessibility(page, 'cadastro rápido recusado')

    expect(await customersOf(cnpj)).toEqual([])
  },
)

test(
  'apagar a quantidade para digitar outra nao tira o produto do carrinho',
  cell({
    journey: 'pdv',
    condition: 'dado-invalido',
    known: [{ triage: 'TRI-025', error: 'apagar a quantidade não deveria tirar o produto' }],
  }),
  async ({ page, isMobile }) => {
    const { cnpj } = await store(page)
    await openCounter(page)
    await productCard(page, COFFEE).click()
    await openCart(page, isMobile)

    await quantityOf(page, COFFEE).click()
    await quantityOf(page, COFFEE).press('End')
    await quantityOf(page, COFFEE).press('Backspace')
    await expect
      .soft(quantityOf(page, COFFEE), 'apagar a quantidade não deveria tirar o produto')
      .toBeVisible({ timeout: 3_000 })
    expect(await writtenBySales(cnpj)).toEqual(NOTHING_SOLD)
  },
)

test(
  'vender sem estoque pede confirmacao e avisa em portugues',
  cell({
    journey: 'pdv',
    condition: 'dado-invalido',
    known: [HIDDEN_MENU, { triage: 'TRI-018', error: 'aviso de estoque ilegível' }],
  }),
  async ({ page, isMobile }) => {
    const { cnpj } = await store(page, { stock: 1 })
    await openCounter(page)
    await productCard(page, COFFEE).click()
    await productCard(page, COFFEE).click()
    await openCart(page, isMobile)
    await checkout(page, 2000).click()

    const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog'))
    await expect(dialog).toContainText(`${COFFEE}: vendendo 2, estoque 1`)
    await checkAccessibility(page, 'venda sem estoque')
    await page.getByRole('button', { name: 'Vender mesmo assim' }).click()
    await pay(page, 'Dinheiro')
    await closeSale(page)
    await expect
      .soft(page.getByRole('status').filter({ hasText: /estoque/iu }), 'aviso de estoque ilegível')
      .toBeVisible({ timeout: 2_000 })

    expect(await salesOf(cnpj)).toHaveLength(1)
    expect(await stockOf(cnpj, COFFEE)).toBe(-1)
  },
)

/* -------------------------------------------------------------------------- */
/* Provedor fora                                                              */
/* -------------------------------------------------------------------------- */

let providers: ProviderFaultsControl | undefined

test.afterEach(async () => {
  await providers?.close()
  providers = undefined
})

const noteStatusOf = (cnpj: string) =>
  query<{ status: string }>(
    `select i.status from invoices i join companies c on c.id = i.company_id where c.cnpj = $1`,
    [cnpj],
  )

test(
  'com a SEFAZ fora, a venda fecha e a nota fica pendente a vista',
  cell({
    journey: 'pdv',
    condition: 'provedor-fora',
    known: [HIDDEN_MENU],
  }),
  async ({ page, isMobile }) => {
    const { cnpj } = await lojaNova(page.request)
    const certificate = await page.request.put('/api/empresa/credenciais-fiscais', {
      data: {
        certificateBase64: A1_MODERNO_ATE_2099,
        certificatePassword: SENHA_DOS_CERTIFICADOS_DE_TESTE,
      },
    })
    expect(certificate.ok(), await certificate.text()).toBe(true)
    const product = await page.request.post('/api/produtos', {
      data: {
        description: COFFEE,
        unitOfMeasure: 'un',
        salePriceCents: 1000,
        costPriceCents: 600,
        stock: 10,
        ncm: '09012100',
        cfop: '5102',
        taxSituationCode: '102',
      },
    })
    expect(product.ok(), await product.text()).toBe(true)
    const [company] = await query<{ id: string }>('select id from companies where cnpj = $1', [
      cnpj,
    ])
    providers = await connectProviderFaults()
    await providers.goDown('fiscal', company!.id)

    await reachPayment(page, isMobile, COFFEE, 1000)
    await pay(page, 'Dinheiro')
    await closeSale(page)
    await page.getByRole('button', { name: /NFC-e/u }).click()
    await expect(page.getByText(/ainda está sendo processada/u)).toBeVisible({ timeout: 40_000 })
    await checkAccessibility(page, 'nota pendente')
    expect(await providers.hits('fiscal', company!.id)).toBeGreaterThan(0)
    expect(await salesOf(cnpj)).toHaveLength(1)
    expect(await noteStatusOf(cnpj)).not.toContainEqual({ status: 'authorized' })

    const [sale] = await query<{ id: string }>('select id from sales where company_id = $1', [
      company!.id,
    ])
    await page.goto(`/app/vendas/${sale!.id}`)
    await expect(page.getByText('NFC-e em processamento')).toBeVisible()
    await checkAccessibility(page, 'venda com nota pendente')
    await expect(page.getByText('Nenhuma NFC-e emitida para esta venda.')).toHaveCount(0)

    /* O provedor volta, e a fila emite sozinha a nota que ficou pedida. */
    await providers.comeBack('fiscal', company!.id)
    await expect
      .poll(() => noteStatusOf(cnpj), { timeout: 90_000, intervals: [2_000] })
      .toEqual([{ status: 'authorized' }])
    expect(await stockOf(cnpj, COFFEE)).toBe(9)
  },
)

/* -------------------------------------------------------------------------- */
/* Internet lenta                                                             */
/* -------------------------------------------------------------------------- */

/** Segura as buscas por codigo de barras ate o teste soltar. */
async function holdLookups(page: Page) {
  let release = () => {}
  const released = new Promise<void>((resolve) => (release = resolve))
  let sent = 0
  await page.route(
    (url) => url.pathname === '/api/produtos' && url.searchParams.has('ean'),
    async (route) => {
      sent++
      await released
      await route.continue()
    },
  )
  return { sent: () => sent, release }
}

test(
  'codigos bipados antes da resposta entram todos no carrinho',
  cell({ journey: 'pdv', condition: 'internet-lenta' }),
  async ({ page, isMobile }) => {
    const coffee = eanNovo()
    const beans = eanNovo()
    const { cnpj } = await store(page, { barcode: coffee })
    await addProduct(page.request, { description: BEANS, barcode: beans, price: 700 })
    await openCounter(page)
    await expect(productCard(page, BEANS)).toBeVisible()

    const lookups = await holdLookups(page)
    await scan(page, coffee)
    await scan(page, coffee)
    await scan(page, beans)
    await expect.poll(lookups.sent).toBe(3)
    let answered = 0
    page.on('requestfinished', (request) => {
      if (request.url().includes('/api/produtos?ean=')) answered++
    })
    lookups.release()
    await expect.poll(() => answered).toBe(3)
    await expect(page.getByText(/adicionado\./u)).toBeVisible()

    await openCart(page, isMobile)
    await page.getByRole('button', { name: /^Finalizar ·/u }).click()
    await pay(page, 'Dinheiro')
    await closeSale(page)

    expect(await itemsOf(cnpj)).toEqual([
      { sale: 1, product: COFFEE, quantity: 2 },
      { sale: 1, product: BEANS, quantity: 1 },
    ])
    expect(await stockOf(cnpj, COFFEE)).toBe(8)
    expect(await stockOf(cnpj, BEANS)).toBe(9)
  },
)

test(
  'item acrescentado depois de uma resposta perdida vira uma venda so dele',
  cell({ journey: 'pdv', condition: 'internet-lenta', known: [HIDDEN_MENU] }),
  async ({ page, isMobile }) => {
    const { cnpj } = await store(page)
    await addProduct(page.request, { description: BEANS, price: 700 })
    await reachPayment(page, isMobile, COFFEE, 1000)
    await pay(page, 'Dinheiro')

    await loseNextResponse(page, '/api/vendas')
    await closeButton(page).click()
    await expect(page.getByText(/A venda pode já ter sido gravada/u)).toBeVisible()

    /* O cliente pede mais um produto antes de a pessoa tentar de novo. */
    await page.getByRole('button', { name: 'Voltar ao carrinho' }).click()
    await productCard(page, BEANS).click()
    await openCart(page, isMobile)
    await checkout(page, 1700).click()
    await pay(page, 'Dinheiro')
    await closeButton(page).click()

    const notice = page.getByRole('alertdialog', { name: 'A venda nº 1 já tinha sido gravada' })
    await expect(notice).toContainText(`Já entrou: 1× ${COFFEE}`)
    await expect(notice).toContainText(`Não entrou: 1× ${BEANS}`)
    await checkAccessibility(page, 'venda que ja tinha entrado')
    expect(await itemsOf(cnpj)).toEqual([{ sale: 1, product: COFFEE, quantity: 1 }])

    await notice.getByRole('button', { name: 'Vender só o que faltou' }).click()
    await openCart(page, isMobile)
    await checkout(page, 700).click()
    await pay(page, 'Dinheiro')
    await closeSale(page)

    expect(await itemsOf(cnpj)).toEqual([
      { sale: 1, product: COFFEE, quantity: 1 },
      { sale: 2, product: BEANS, quantity: 1 },
    ])
    expect((await paymentsOf(cnpj)).map((p) => [p.sale, p.amount])).toEqual([
      [1, 1000],
      [2, 700],
    ])
    expect(await stockOf(cnpj, COFFEE)).toBe(9)
    expect(await stockOf(cnpj, BEANS)).toBe(9)
  },
)

test(
  'sem conexao no leitor, a mensagem nao culpa o codigo',
  cell({
    journey: 'pdv',
    condition: 'internet-lenta',
    known: [{ triage: 'TRI-022', error: 'sem conexão não é código fora do catálogo' }],
  }),
  async ({ page, isMobile }) => {
    const ean = eanNovo()
    const { cnpj } = await store(page, { barcode: ean })
    await openCounter(page)
    await productCard(page, COFFEE).click()

    await page.route(
      (url) => url.searchParams.has('ean'),
      (route) => route.abort('connectionfailed'),
    )
    await scan(page, ean)
    await expect
      .soft(page.getByText(/sem conex|sua internet/iu), 'sem conexão não é código fora do catálogo')
      .toBeVisible({ timeout: 3_000 })
    await openCart(page, isMobile)
    await expect(quantityOf(page, COFFEE)).toHaveValue('1')
    expect(await writtenBySales(cnpj)).toEqual(NOTHING_SOLD)
  },
)

test(
  'catalogo e cadastro de cliente lentos mostram que estao trabalhando',
  cell({ journey: 'pdv', condition: 'internet-lenta', known: [HIDDEN_MENU] }),
  async ({ page }) => {
    const { cnpj } = await store(page)
    await page.goto('/app/vendas/nova')
    await aceitarCookies(page)

    await page.getByRole('button', { name: 'Cadastrar novo' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Nome').fill('Marta Lenta')
    await dialog.getByLabel('Celular com DDD').fill('41988776655')
    const saving = await holdPosts(page, '/api/clientes')
    await dialog.getByRole('button', { name: 'Cadastrar e continuar' }).click()
    const button = dialog.getByRole('button', { name: /Salvando/u })
    await expect(button).toBeDisabled()
    await button.click({ force: true })
    await page.keyboard.press('Escape')
    await expect(dialog).toBeVisible()
    await checkAccessibility(page, 'salvando cliente')
    expect(saving.sent()).toBe(1)

    let releaseCatalog = () => {}
    const catalogReleased = new Promise<void>((resolve) => (releaseCatalog = resolve))
    await page.route(
      (url) => url.pathname === '/api/produtos',
      async (route) => {
        await catalogReleased
        await route.continue()
      },
    )
    saving.release()
    await expect(page.getByRole('status', { name: 'Carregando' })).toBeVisible()
    releaseCatalog()
    await expect(productCard(page, COFFEE)).toBeVisible()

    expect(await customersOf(cnpj)).toEqual([{ name: 'Marta Lenta', phone: '41988776655' }])
  },
)

/* -------------------------------------------------------------------------- */
/* Clique duplo                                                               */
/* -------------------------------------------------------------------------- */

test(
  'clique duplo em fechar uma venda dividida grava uma so',
  cell({ journey: 'pdv', condition: 'clique-duplo' }),
  async ({ page, isMobile }) => {
    const { cnpj } = await store(page, { price: 2500 })
    await reachPayment(page, isMobile, COFFEE, 2500)
    await pay(page, 'Pix', '10')
    await pay(page, 'Dinheiro')

    const sales = countPosts(page, '/api/vendas')
    await closeButton(page).dblclick()
    await expect(saleClosed(page)).toBeVisible()
    expect(sales()).toBe(1)
    expect(await salesOf(cnpj)).toHaveLength(1)
    expect(await writtenBySales(cnpj)).toEqual({
      sales: 1,
      items: 1,
      payments: 2,
      receivables: 2,
      movements: 1,
    })
    expect(await stockOf(cnpj, COFFEE)).toBe(9)
  },
)

test(
  'clique duplo num pagamento parcial lanca uma parte so',
  cell({ journey: 'pdv', condition: 'clique-duplo' }),
  async ({ page, isMobile }) => {
    const { cnpj } = await store(page, { price: 2500 })
    await reachPayment(page, isMobile, COFFEE, 2500)
    await page.getByLabel(/^Valor/u).fill('10')
    await page.getByRole('button', { name: 'Confirmar recebimento em Dinheiro' }).dblclick()
    await expect(page.getByRole('button', { name: /^Corrigir Dinheiro/u }).first()).toBeVisible()

    await expect
      .soft(
        page.getByRole('button', { name: /^Corrigir Dinheiro/u }),
        'o segundo clique lançou o restante',
      )
      .toHaveCount(1, { timeout: 2_000 })
    expect(await writtenBySales(cnpj)).toEqual(NOTHING_SOLD)
  },
)

/* O segundo toque de gente chega devagar: o que protege nao pode ser um relogio. */
const SLOW_DOUBLE_TAP_MS = 800
/* Tecla segurada: o navegador repete o Enter, e cada repeticao aciona o botao focado. */
const HELD_KEY_REPEATS = 6

/** Dois toques no MESMO ponto da tela, como o dedo: o segundo cai no que estiver ali. */
async function slowDoubleTap(page: Page, button: Locator): Promise<void> {
  await button.scrollIntoViewIfNeeded()
  const box = (await button.boundingBox())!
  await button.click()
  await page.waitForTimeout(SLOW_DOUBLE_TAP_MS)
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
}

async function holdEnter(page: Page, button: Locator): Promise<void> {
  await button.focus()
  for (let i = 0; i < HELD_KEY_REPEATS; i++) {
    await page.keyboard.down('Enter')
    await page.waitForTimeout(100)
  }
  await page.keyboard.up('Enter')
}

const methodButton = (page: Page, method: string) =>
  page.getByRole('button', { name: new RegExp(`^${method}`, 'u') })
const confirmButton = (page: Page, method: string) =>
  page.getByRole('button', { name: `Confirmar recebimento em ${method}` })
const paymentRows = (page: Page) => page.getByRole('button', { name: /^Corrigir /u })
const remainderNotice = (page: Page, cents: number) =>
  page.getByText(
    new RegExp(`Falta ${money(cents).source}\\. Escolha a forma de pagamento do restante`, 'u'),
  )

test(
  'toque duplo lento lanca uma parte so, em qualquer forma de pagamento',
  cell({ journey: 'pdv', condition: 'clique-duplo' }),
  async ({ page, isMobile }) => {
    const { cnpj } = await store(page, { price: 2500 })
    await customerWithLimit(page.request, 'Joana Fiado', 10_000)
    await pickCustomer(page, 'Joana Fiado')
    await productCard(page, COFFEE).click()
    await cartToPayment(page, isMobile, 2500)

    const methods = [
      { method: 'Dinheiro', confirm: confirmButton(page, 'Dinheiro') },
      { method: 'Pix', confirm: confirmButton(page, 'Pix') },
      { method: 'Débito', confirm: confirmButton(page, 'Débito') },
      { method: 'Crédito', confirm: confirmButton(page, 'Crédito') },
      { method: 'Fiado', confirm: page.getByRole('button', { name: 'Lançar no fiado' }) },
    ]
    for (const { method, confirm } of methods) {
      await methodButton(page, method).click()
      await page.getByLabel(/^Valor/u).fill('10')
      await slowDoubleTap(page, confirm)
      await expect(paymentRows(page), `${method}: o segundo toque lançou o restante`).toHaveCount(1)
      await page.getByRole('button', { name: 'Remover pagamento' }).click()
      await expect(paymentRows(page)).toHaveCount(0)
    }
    expect(await writtenBySales(cnpj)).toEqual(NOTHING_SOLD)
  },
)

test(
  'enter segurado lanca uma parte so',
  cell({ journey: 'pdv', condition: 'clique-duplo' }),
  async ({ page, isMobile }) => {
    const { cnpj } = await store(page, { price: 2500 })
    await reachPayment(page, isMobile, COFFEE, 2500)

    await page.getByLabel(/^Valor/u).fill('10')
    await holdEnter(page, confirmButton(page, 'Dinheiro'))

    await expect(paymentRows(page)).toHaveCount(1)
    await expect(closeButton(page)).toBeDisabled()
    expect(await writtenBySales(cnpj)).toEqual(NOTHING_SOLD)
  },
)

test(
  'repetir o toque depois de pagar tudo nao fecha a venda',
  cell({ journey: 'pdv', condition: 'clique-duplo' }),
  async ({ page, isMobile }) => {
    const { cnpj } = await store(page, { price: 2500 })
    await reachPayment(page, isMobile, COFFEE, 2500)

    await slowDoubleTap(page, confirmButton(page, 'Dinheiro'))
    await expect(paymentRows(page)).toHaveCount(1)
    await expect(closeButton(page)).toBeEnabled()

    await page.getByRole('button', { name: 'Remover pagamento' }).click()
    await holdEnter(page, confirmButton(page, 'Dinheiro'))
    await expect(paymentRows(page)).toHaveCount(1)
    expect(await writtenBySales(cnpj)).toEqual(NOTHING_SOLD)
  },
)

test(
  'dividir em duas formas pelo teclado diz quanto falta e nao perde o foco',
  cell({ journey: 'pdv', condition: 'caminho-feliz', known: [HIDDEN_MENU] }),
  async ({ page, isMobile }) => {
    const { cnpj } = await store(page, { price: 2500 })
    await reachPayment(page, isMobile, COFFEE, 2500)

    await page.getByLabel(/^Valor/u).fill('10')
    await confirmButton(page, 'Dinheiro').focus()
    await page.keyboard.press('Enter')

    await expect(remainderNotice(page, 1500)).toBeFocused()
    await expect(page.getByRole('button', { name: 'Escolha a forma do restante' })).toBeDisabled()
    await checkAccessibility(page, 'restante por pagar')

    await remainderNotice(page, 1500).focus()
    await page.keyboard.press('Tab')
    await expect(methodButton(page, 'Dinheiro')).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(methodButton(page, 'Pix')).toBeFocused()
    await page.keyboard.press('Enter')
    await confirmButton(page, 'Pix').focus()
    await page.keyboard.press('Enter')

    await expect(page.getByText('Pagamento completo')).toBeVisible()
    await expect(page.locator(':focus')).toContainText('Pagamento completo')
    await closeSale(page)
    expect(await paymentsOf(cnpj)).toEqual([
      { sale: 1, method: 'cash', amount: 1000, installments: null },
      { sale: 1, method: 'pix', amount: 1500, installments: null },
    ])
  },
)

test(
  'voltar ao carrinho com uma parte lancada ainda pede a forma do restante',
  cell({ journey: 'pdv', condition: 'clique-duplo' }),
  async ({ page, isMobile }) => {
    const { cnpj } = await store(page, { price: 2500 })
    await reachPayment(page, isMobile, COFFEE, 2500)
    await pay(page, 'Dinheiro', '10')

    await page.getByRole('button', { name: 'Voltar ao carrinho' }).click()
    await cartToPayment(page, isMobile, 2500)

    await expect(remainderNotice(page, 1500)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Escolha a forma do restante' })).toBeDisabled()
    expect(await writtenBySales(cnpj)).toEqual(NOTHING_SOLD)
  },
)

test(
  'remover e corrigir mexem so no pagamento escolhido, mesmo no mesmo milissegundo',
  cell({ journey: 'pdv', condition: 'clique-duplo' }),
  async ({ page, isMobile }) => {
    const { cnpj } = await store(page, { price: 2500 })
    await page.clock.setFixedTime(new Date())
    await reachPayment(page, isMobile, COFFEE, 2500)
    await pay(page, 'Dinheiro', '10')
    await pay(page, 'Pix', '5')
    await expect(paymentRows(page)).toHaveCount(2)

    await page.getByRole('button', { name: 'Remover pagamento' }).first().click()
    await expect(paymentRows(page)).toHaveCount(1)

    await page.getByRole('button', { name: /^Corrigir Pix/u }).click()
    await expect(page.getByLabel(/^Valor/u)).toHaveValue('5,00')
    await confirmButton(page, 'Pix').click()
    await expect(page.getByRole('button', { name: /^Corrigir Pix/u })).toHaveCount(1)
    await expect(paymentRows(page)).toHaveCount(1)
    expect(await writtenBySales(cnpj)).toEqual(NOTHING_SOLD)
  },
)

test(
  'clique duplo no cadastro rapido e no orcamento gera um registro de cada',
  cell({ journey: 'pdv', condition: 'clique-duplo' }),
  async ({ page, isMobile }) => {
    const { cnpj } = await store(page)
    await page.goto('/app/vendas/nova')
    await aceitarCookies(page)
    await page.getByRole('button', { name: 'Cadastrar novo' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Nome').fill('Marta Dupla')
    await dialog.getByLabel('Celular com DDD').fill('41988776655')
    const customers = countPosts(page, '/api/clientes')
    await dialog.getByRole('button', { name: 'Cadastrar e continuar' }).dblclick()
    await expect(productCard(page, COFFEE)).toBeVisible()
    expect(customers()).toBe(1)

    await productCard(page, COFFEE).click()
    await openCart(page, isMobile)
    const quotes = countPosts(page, '/api/orcamentos')
    await page.getByRole('button', { name: 'Salvar como orçamento' }).dblclick()
    await page.waitForURL(/\/app\/orcamentos\/.+/u)
    expect(quotes()).toBe(1)

    expect(await customersOf(cnpj)).toHaveLength(1)
    expect(
      await query(
        `select count(*)::int as quotes from quotes q join companies c on c.id = q.company_id
          where c.cnpj = $1`,
        [cnpj],
      ),
    ).toEqual([{ quotes: 1 }])
    expect(await writtenBySales(cnpj)).toEqual(NOTHING_SOLD)
  },
)

/* -------------------------------------------------------------------------- */
/* Sessao vencida                                                             */
/* -------------------------------------------------------------------------- */

test(
  'sessao vencida no leitor: a mensagem fala da sessao',
  cell({
    journey: 'pdv',
    condition: 'sessao-vencida',
    known: [{ triage: 'TRI-022', error: 'sessão vencida não é código fora do catálogo' }],
  }),
  async ({ page, isMobile }) => {
    const ean = eanNovo()
    const { cnpj } = await store(page, { barcode: ean })
    await openCounter(page)
    await productCard(page, COFFEE).click()

    await expireSession(page)
    await scan(page, ean)
    await expect
      .soft(
        page.getByText(/entre na sua conta|sess(ão|ao)/iu).first(),
        'sessão vencida não é código fora do catálogo',
      )
      .toBeVisible({ timeout: 3_000 })
    await openCart(page, isMobile)
    await expect(quantityOf(page, COFFEE)).toHaveValue('1')
    expect(await writtenBySales(cnpj)).toEqual(NOTHING_SOLD)
  },
)

test(
  'sessao vencida no fechamento com desconto: nada pela metade, e sai uma vez',
  cell({
    journey: 'pdv',
    condition: 'sessao-vencida',
    known: [{ triage: 'TRI-014', error: 'sessão vencida deveria levar ao login' }],
  }),
  async ({ page, isMobile }) => {
    const { cnpj } = await store(page, { price: 3000 })
    await openCounter(page)
    await productCard(page, COFFEE).click()
    await openCart(page, isMobile)
    await page.getByRole('button', { name: 'Dar desconto' }).click()
    await page.getByLabel('Percentual (%)').fill('10')
    await page.getByRole('button', { name: 'Aplicar' }).click()
    await checkout(page, 2700).click()
    await pay(page, 'Pix', '7')
    await pay(page, 'Dinheiro')

    await expireSession(page)
    await closeButton(page).click()
    await expect(page.getByText('Entre na sua conta para continuar.')).toBeVisible()
    expect(await writtenBySales(cnpj)).toEqual(NOTHING_SOLD)
    await expect
      .soft(page, 'sessão vencida deveria levar ao login com aviso')
      .toHaveURL(/\/login/u, { timeout: 5_000 })

    await logInAnotherTab(page, `e2e-${cnpj}@teste.local`)
    await closeSale(page)
    expect(await salesOf(cnpj)).toEqual([{ number: 1, gross: 3000, discount: 300, change: 0 }])
    expect(await paymentsOf(cnpj)).toEqual([
      { sale: 1, method: 'cash', amount: 2000, installments: null },
      { sale: 1, method: 'pix', amount: 700, installments: null },
    ])
    expect(await stockOf(cnpj, COFFEE)).toBe(9)
  },
)

/* -------------------------------------------------------------------------- */
/* Duas abas                                                                  */
/* -------------------------------------------------------------------------- */

test(
  'a ultima unidade vendida em duas abas deixa o estoque certo e avisa a segunda',
  cell({
    journey: 'pdv',
    condition: 'duas-abas',
    known: [{ triage: 'TRI-018', error: 'aviso de estoque ilegível' }],
  }),
  async ({ page, context, isMobile }) => {
    const { cnpj } = await store(page, { stock: 1 })
    await reachPayment(page, isMobile, COFFEE, 1000)
    const second = await context.newPage()
    await reachPayment(second, isMobile, COFFEE, 1000)
    await pay(page, 'Dinheiro')
    await pay(second, 'Dinheiro')
    await closeSale(page)
    await closeSale(second)

    /* A segunda aba ainda mostrava 1 em estoque: so o servidor podia avisar. */
    await expect
      .soft(
        second.getByRole('status').filter({ hasText: /estoque/iu }),
        'aviso de estoque ilegível',
      )
      .toBeVisible({ timeout: 2_000 })
    expect((await salesOf(cnpj)).map((s) => s.number)).toEqual([1, 2])
    expect(await stockOf(cnpj, COFFEE)).toBe(-1)
  },
)

test(
  'o mesmo orcamento aberto em duas abas vira uma venda so',
  cell({
    journey: 'pdv',
    condition: 'duas-abas',
    known: [HIDDEN_MENU, { triage: 'TRI-091', error: 'foco · button "Entendi"' }],
  }),
  async ({ page, context, isMobile }) => {
    const { cnpj, id } = await store(page)
    const customer = await clienteNovo(page.request, 'Marta Orcamento')
    const created = await page.request.post('/api/orcamentos', {
      data: {
        customerId: customer.id,
        items: [{ productId: id, quantity: 2, unitPriceCents: 1000 }],
        validUntil: new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10),
      },
    })
    expect(created.ok(), await created.text()).toBe(true)
    const quote = (await created.json()) as { id: string }

    const openQuote = async (tab: Page) => {
      await tab.goto(`/app/vendas/nova?orcamento=${quote.id}`)
      await aceitarCookies(tab)
      await cartToPayment(tab, isMobile, 2000)
      await pay(tab, 'Dinheiro')
    }
    await openQuote(page)
    const second = await context.newPage()
    await openQuote(second)

    await closeSale(page)
    await closeButton(second).click()
    await expect(
      second.getByRole('alertdialog', { name: 'Este orçamento já virou a venda nº 1' }),
    ).toBeVisible()
    await checkAccessibility(second, 'orcamento ja vendido em outra aba')

    expect(await writtenBySales(cnpj)).toEqual({
      sales: 1,
      items: 1,
      payments: 1,
      receivables: 1,
      movements: 1,
    })
    expect(await stockOf(cnpj, COFFEE)).toBe(8)
    const [stored] = await query<{ status: string; sale: number }>(
      `select q.status, s.number::int as sale from quotes q join sales s on s.id = q.sale_id
        where q.id = $1`,
      [quote.id],
    )
    expect(stored).toEqual({ status: 'converted', sale: 1 })
  },
)

test(
  'fiado do mesmo cliente em duas abas respeita o limite',
  cell({ journey: 'pdv', condition: 'duas-abas', known: [HIDDEN_MENU] }),
  async ({ page, context, isMobile }) => {
    const { cnpj } = await store(page, { price: 2500 })
    await customerWithLimit(page.request, 'Joana Fiado', 3000)

    const prepare = async (tab: Page) => {
      await pickCustomer(tab, 'Joana Fiado')
      await productCard(tab, COFFEE).click()
      await cartToPayment(tab, isMobile, 2500)
      await toWallet(tab)
    }
    await prepare(page)
    const second = await context.newPage()
    await prepare(second)

    await closeSale(page)
    await closeButton(second).click()
    await expect(second.getByText(/Fiado acima do limite/u)).toBeVisible()
    await checkAccessibility(second, 'fiado recusado na segunda aba')

    expect(await writtenBySales(cnpj)).toEqual({
      sales: 1,
      items: 1,
      payments: 1,
      receivables: 1,
      movements: 1,
    })
    expect(await walletOf(cnpj)).toEqual([{ balance: 2500 }])
    expect(await stockOf(cnpj, COFFEE)).toBe(9)
  },
)
