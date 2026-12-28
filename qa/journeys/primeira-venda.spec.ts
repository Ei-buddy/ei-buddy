import { aceitarCookies, lojaNova, produtoNovo } from '../../e2e/apoio'
import {
  connectProviderFaults,
  type ProviderFaultsControl,
} from '@na-regua/provider-faults/control'
import type { Page } from '@playwright/test'
import { checkAccessibility } from '../accessibility'
import { cell, expect, test } from '../campaign'
import { query } from '../database'
import {
  HIDDEN_MENU,
  HIDDEN_PANELS,
  NOTHING_SOLD,
  SECRET,
  accountCreated,
  accountsOf,
  advanceToTerms,
  checkout,
  closeButton,
  closeSale,
  countPosts,
  expireSession,
  fillAccountData,
  formAlert,
  holdPosts,
  logInAnotherTab,
  loseNextResponse,
  newOwner,
  openCart,
  openCounter,
  openTerms,
  pay,
  paymentsOf,
  productCard,
  reachPayment,
  saleClosed,
  salesOf,
  stockOf,
  submitAccount,
  writtenBySales,
  type Owner,
} from './sales-support'

/**
 * Do cadastro ate a primeira venda — NR-423. Cada caso cria a propria loja; a
 * do caminho feliz e das falhas de cadastro, pela tela.
 */
const PRODUCT = 'Arroz Campanha 5kg'
const PRICE_CENTS = 2890

const stockUp = (page: Page) =>
  produtoNovo(page.request, { description: PRODUCT, salePriceCents: PRICE_CENTS, stock: 5 })

/* A loja e preparacao: o cadastro pela tela ja e provado nos casos dele. */
async function storeWithProduct(page: Page): Promise<string> {
  const { cnpj } = await lojaNova(page.request)
  await stockUp(page)
  return cnpj
}

const oneCashSale = async (cnpj: string): Promise<void> => {
  expect(await salesOf(cnpj)).toEqual([{ number: 1, gross: PRICE_CENTS, discount: 0, change: 0 }])
  expect(await paymentsOf(cnpj)).toEqual([
    { sale: 1, method: 'cash', amount: PRICE_CENTS, installments: null },
  ])
  expect(await writtenBySales(cnpj)).toEqual({
    sales: 1,
    items: 1,
    payments: 1,
    receivables: 1,
    movements: 1,
  })
  expect(await stockOf(cnpj, PRODUCT)).toBe(4)
}

/* -------------------------------------------------------------------------- */
/* Caminho feliz                                                              */
/* -------------------------------------------------------------------------- */

test(
  'cadastra a loja e fecha a primeira venda',
  cell({ journey: 'primeira-venda', condition: 'caminho-feliz', known: HIDDEN_PANELS }),
  async ({ page, isMobile }) => {
    const owner = newOwner()
    const startedAt = Date.now()

    await page.goto('/criar-conta')
    await aceitarCookies(page)
    await fillAccountData(page, owner)
    await checkAccessibility(page, 'cadastro, dados')
    await page.getByRole('button', { name: 'Continuar', exact: true }).click()

    await expect(page.getByRole('button', { name: 'Continuar sem cupom' })).toBeVisible()
    await checkAccessibility(page, 'cadastro, cupom')
    await page.getByRole('button', { name: 'Continuar sem cupom' }).click()

    await page.getByRole('checkbox').check()
    await checkAccessibility(page, 'cadastro, termos')
    await submitAccount(page)
    await expect(accountCreated(page)).toBeVisible()
    await checkAccessibility(page, 'conta criada')

    await stockUp(page)

    await openCounter(page)
    await expect(productCard(page, PRODUCT)).toBeVisible()
    await checkAccessibility(page, 'nova venda, produtos')
    await productCard(page, PRODUCT).click()
    await openCart(page, isMobile)
    await checkAccessibility(page, 'nova venda, carrinho')
    await checkout(page, PRICE_CENTS).click()

    const receive = page.getByRole('button', { name: 'Confirmar recebimento em Dinheiro' })
    await expect(receive).toBeVisible()
    await checkAccessibility(page, 'nova venda, pagamento')
    await receive.click()
    await closeSale(page)
    const seconds = Math.round((Date.now() - startedAt) / 1000)
    await checkAccessibility(page, 'venda fechada')

    await oneCashSale(owner.cnpj)

    /* M3 da spec 014: da criacao da conta ate a primeira venda, como o banco viu. */
    const [measured] = await query<{ seconds: number }>(
      `select round(extract(epoch from (s.created_at - c.created_at)))::int as seconds
         from sales s join companies c on c.id = s.company_id where c.cnpj = $1`,
      [owner.cnpj],
    )
    const note = `jornada inteira ${seconds} s; da conta criada a venda ${measured?.seconds} s (M3)`
    test.info().annotations.push({ type: 'tempo', description: note })
    console.log(`[tempo] primeira venda (${test.info().project.name}): ${note}`)
  },
)

/* -------------------------------------------------------------------------- */
/* Dado invalido                                                              */
/* -------------------------------------------------------------------------- */

test(
  'cadastro com dados errados diz qual campo e nao apaga o resto',
  cell({
    journey: 'primeira-venda',
    condition: 'dado-invalido',
    /* O foco fora da tela depende do tempo de resposta, e so acontece no celular. */
    known: [
      { triage: 'TRI-015', error: 'o aviso não pode sumir ao sair do campo' },
      {
        triage: 'TRI-015',
        error: 'div "Criar conta como usuárioCadastrar como P',
        screens: ['celular'],
      },
    ],
  }),
  async ({ page, request }) => {
    /* A outra loja, em um contexto proprio: o navegador do teste fica sem sessao. */
    const taken = await lojaNova(request)
    const owner = newOwner()

    await page.goto('/criar-conta')
    await aceitarCookies(page)
    await page.getByRole('button', { name: 'Continuar', exact: true }).click()
    for (const message of [
      'Informe seu nome completo.',
      'Informe seu e-mail.',
      'Informe a razão social.',
      'Informe o CNPJ.',
      'Informe seu telefone.',
      'Crie uma senha.',
      'Repita a senha.',
    ]) {
      await expect(page.getByText(message)).toBeVisible()
    }
    await checkAccessibility(page, 'cadastro, campos vazios')

    const wrong: Owner = {
      name: 'Dona',
      email: 'dona@loja',
      legalName: owner.legalName,
      cnpj: '11.111.111/1111-11',
      phone: '4199',
    }
    await fillAccountData(page, wrong)
    await page.getByLabel('Senha', { exact: true }).fill('12345678')
    await page.getByLabel('Confirmar senha').fill('12345679')
    await page.getByRole('button', { name: 'Continuar', exact: true }).click()
    for (const message of [
      'Informe nome e sobrenome.',
      'E-mail inválido.',
      'CNPJ inválido.',
      'Telefone inválido. Use DDD + número.',
      'Use letras e números.',
      'As senhas não conferem.',
    ]) {
      await expect(page.getByText(message)).toBeVisible()
    }
    await expect(page.getByLabel('Nome completo')).toHaveValue('Dona')
    await expect(page.getByLabel('Razão social da empresa')).toHaveValue(owner.legalName)
    await expect(page.getByLabel('Senha', { exact: true })).toHaveValue('12345678')

    /* Ja em uso por outra conta: o servidor diz no campo, ainda na primeira etapa. */
    await fillAccountData(page, {
      ...owner,
      cnpj: taken.cnpj,
      email: `e2e-${taken.cnpj}@teste.local`,
      phone: `419${taken.cnpj.slice(0, 8)}`,
    })
    await page.getByRole('button', { name: 'Continuar', exact: true }).click()
    await expect(page.getByText(/Este CNPJ já tem cadastro/u)).toBeVisible()
    await expect(page.getByText(/Já existe uma conta com este e-mail/u)).toBeVisible()
    await expect(page.getByText(/Este celular já está em uso/u)).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Cupom de parceiro' })).toHaveCount(0)
    await checkAccessibility(page, 'cadastro, dados em uso')

    /* Sair do campo sem mudar nada: o aviso tem de ficar. A conferencia e
       segurada para o resultado nao depender da pressa do servidor. */
    const check = await holdPosts(page, '/api/auth/signup/disponibilidade')
    await page.getByLabel('CNPJ').focus()
    await page.keyboard.press('Tab')
    await expect.poll(check.sent).toBeGreaterThan(0)
    await expect
      .soft(page.getByText(/Este CNPJ já tem cadastro/u), 'o aviso não pode sumir ao sair do campo')
      .toBeVisible({ timeout: 2_000 })
    check.release()
    await expect(page.getByText(/Este CNPJ já tem cadastro/u)).toBeVisible()

    await fillAccountData(page, owner)
    await page.getByRole('button', { name: 'Continuar', exact: true }).click()
    const coupon = page.getByLabel(/Cupom de indicação/u)
    await coupon.fill('NAOEXISTE')
    await expect(page.locator('[id$="-status"]')).not.toHaveText(/Verificando|^Se alguém/u)
    await expect(coupon).toHaveValue('NAOEXISTE')
    await expect(coupon).toHaveAttribute('aria-invalid', 'true')
    await checkAccessibility(page, 'cadastro, cupom recusado')

    await page.getByRole('button', { name: 'Voltar' }).click()
    await expect(page.getByLabel('Nome completo')).toHaveValue(owner.name)
    await expect(page.getByLabel('Razão social da empresa')).toHaveValue(owner.legalName)
    await expect(page.getByLabel('Confirmar senha')).toHaveValue(SECRET)

    expect(await accountsOf(owner)).toEqual([{ companies: 0, users: 0 }])
  },
)

test(
  'primeira venda com pagamento errado e recusada e o carrinho fica',
  cell({ journey: 'primeira-venda', condition: 'dado-invalido' }),
  async ({ page, isMobile }) => {
    const cnpj = await storeWithProduct(page)
    await reachPayment(page, isMobile, PRODUCT, PRICE_CENTS)

    await pay(page, 'Dinheiro', '0')
    await expect(page.getByText('Informe um valor maior que zero.')).toBeVisible()
    await pay(page, 'Pix', '50')
    await expect(page.getByText(/maior que o restante a pagar/u)).toBeVisible()
    await expect(page.getByLabel(/^Valor/u)).toHaveValue('50')
    await pay(page, 'Pix', '10')
    await expect(closeButton(page)).toBeDisabled()

    await page.getByRole('button', { name: 'Voltar ao carrinho' }).click()
    await openCart(page, isMobile)
    await expect(page.getByLabel(`Quantidade de ${PRODUCT}`)).toHaveValue('1')

    expect(await writtenBySales(cnpj)).toEqual(NOTHING_SOLD)
    expect(await stockOf(cnpj, PRODUCT)).toBe(5)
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

test(
  'com o e-mail fora, o Parceiro ainda cria a conta e vende',
  cell({ journey: 'primeira-venda', condition: 'provedor-fora', known: [HIDDEN_MENU] }),
  async ({ page, isMobile }) => {
    const owner = newOwner()
    providers = await connectProviderFaults()
    await providers.goDown('email', owner.email)

    await page.goto('/criar-conta')
    await aceitarCookies(page)
    await fillAccountData(page, owner)
    await page.getByLabel('Cadastrar como Parceiro').check()
    await page.getByLabel(/^Tipo de chave/u).selectOption('EMAIL')
    await page.getByLabel(/^Chave PIX/u).fill(owner.email)
    await page.getByLabel(/quer ser Parceiro/u).fill('Atendo vários mercadinhos do bairro.')
    await checkAccessibility(page, 'cadastro, parceiro')
    await advanceToTerms(page)
    await submitAccount(page)
    await expect(accountCreated(page)).toBeVisible()
    expect(await providers.hits('email', owner.email)).toBeGreaterThan(0)

    await stockUp(page)
    await reachPayment(page, isMobile, PRODUCT, PRICE_CENTS)
    await pay(page, 'Dinheiro')
    await closeSale(page)
    await checkAccessibility(page, 'venda fechada sem e-mail')

    /* A candidatura ficou na fila de aprovacao, mesmo sem o aviso ter saido. */
    expect(
      await query(
        `select count(*)::int as applications from partners a
           join companies c on c.id = a.owner_company_id where c.cnpj = $1`,
        [owner.cnpj],
      ),
    ).toEqual([{ applications: 1 }])
    await oneCashSale(owner.cnpj)
  },
)

/* -------------------------------------------------------------------------- */
/* Internet lenta                                                             */
/* -------------------------------------------------------------------------- */

test(
  'com a internet lenta, a tela mostra que esta trabalhando e nao manda duas vezes',
  cell({ journey: 'primeira-venda', condition: 'internet-lenta', known: [HIDDEN_MENU] }),
  async ({ page, isMobile }) => {
    const owner = newOwner()
    await openTerms(page, owner)

    const signup = await holdPosts(page, '/api/auth/signup')
    await page.getByRole('button', { name: 'Criar conta' }).click()
    const creating = page.getByRole('button', { name: /Criando conta/u })
    await expect(creating).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Voltar' })).toBeDisabled()
    await checkAccessibility(page, 'cadastro, criando conta')
    await creating.click({ force: true })
    expect(signup.sent()).toBe(1)
    signup.release()
    /* Se o limite do cadastro recusar, a mensagem aparece e o teste repete. */
    await expect(accountCreated(page).or(formAlert(page))).toBeVisible({ timeout: 30_000 })
    if (!(await accountCreated(page).isVisible())) await submitAccount(page)

    await stockUp(page)
    await reachPayment(page, isMobile, PRODUCT, PRICE_CENTS)
    await pay(page, 'Dinheiro')

    const sale = await holdPosts(page, '/api/vendas')
    await closeButton(page).click()
    const closing = page.getByRole('button', { name: /Fechando/u })
    await expect(closing).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Voltar ao carrinho' })).toBeDisabled()
    await checkAccessibility(page, 'nova venda, fechando')
    await closing.click({ force: true })
    expect(sale.sent()).toBe(1)
    sale.release()
    await expect(saleClosed(page)).toBeVisible()

    expect(await accountsOf(owner)).toEqual([{ companies: 1, users: 1 }])
    await oneCashSale(owner.cnpj)
  },
)

test(
  'resposta do cadastro perdida: a pessoa fica sabendo que a conta ja existe',
  cell({
    journey: 'primeira-venda',
    condition: 'internet-lenta',
    known: [{ triage: 'TRI-013', error: 'cadastro repetido deveria mandar entrar' }],
  }),
  async ({ page, request }) => {
    const owner = newOwner()
    await openTerms(page, owner)

    /* O servidor cria a conta, e a resposta (com o cookie) nao chega. */
    await page.route(
      '**/api/auth/signup',
      async (route) => {
        const arrived = await request.fetch(route.request())
        if (arrived.status() !== 201) return route.fulfill({ response: arrived })
        await route.abort('connectionfailed')
      },
      { times: 2 },
    )
    await submitAccount(page)
    await expect(formAlert(page)).toContainText('Sem conexão. Verifique sua internet.')
    await expect(page.getByRole('checkbox')).toBeChecked()
    await checkAccessibility(page, 'cadastro, sem conexao')
    expect(await accountsOf(owner)).toEqual([{ companies: 1, users: 1 }])

    await page.unroute('**/api/auth/signup')
    await submitAccount(page)
    await expect
      .soft(formAlert(page), 'cadastro repetido deveria mandar entrar na conta criada')
      .toContainText(/Já existe uma conta|entr(e|ar) (com|na) /iu, { timeout: 5_000 })
    expect(await accountsOf(owner)).toEqual([{ companies: 1, users: 1 }])

    /* A saida que existe: entrar com o que acabou de digitar. */
    await logInAnotherTab(page, owner.email)
  },
)

test(
  'resposta da primeira venda perdida: repetir nao vende duas vezes',
  cell({ journey: 'primeira-venda', condition: 'internet-lenta', known: [HIDDEN_MENU] }),
  async ({ page, isMobile }) => {
    const cnpj = await storeWithProduct(page)
    await reachPayment(page, isMobile, PRODUCT, PRICE_CENTS)
    await pay(page, 'Dinheiro')

    await loseNextResponse(page, '/api/vendas')
    await closeButton(page).click()
    await expect(page.getByText(/Sem conexão/u)).toBeVisible()
    await expect(closeButton(page)).toBeEnabled()
    await checkAccessibility(page, 'nova venda, sem conexao')

    await closeSale(page)
    await expect(page.getByText('Esta venda já tinha sido fechada (nº 1).')).toBeVisible()
    await oneCashSale(cnpj)
  },
)

/* -------------------------------------------------------------------------- */
/* Clique duplo                                                               */
/* -------------------------------------------------------------------------- */

test(
  'clique duplo no cadastro e no fechamento gera um registro de cada',
  cell({ journey: 'primeira-venda', condition: 'clique-duplo' }),
  async ({ page, isMobile }) => {
    const owner = newOwner()
    await openTerms(page, owner)

    const signups = countPosts(page, '/api/auth/signup')
    const attempts = await submitAccount(page, () =>
      page.getByRole('button', { name: 'Criar conta' }).dblclick(),
    )
    await expect(accountCreated(page)).toBeVisible()
    expect(signups()).toBe(attempts)
    expect(await accountsOf(owner)).toEqual([{ companies: 1, users: 1 }])

    await stockUp(page)
    await reachPayment(page, isMobile, PRODUCT, PRICE_CENTS)
    await page.getByRole('button', { name: 'Confirmar recebimento em Dinheiro' }).dblclick()

    const sales = countPosts(page, '/api/vendas')
    await closeButton(page).dblclick()
    await expect(saleClosed(page)).toBeVisible()
    expect(sales()).toBe(1)
    await oneCashSale(owner.cnpj)
  },
)

/* -------------------------------------------------------------------------- */
/* Sessao vencida                                                             */
/* -------------------------------------------------------------------------- */

test(
  'sessao vencida no fechamento: nada se perde, e a venda sai depois de entrar',
  cell({
    journey: 'primeira-venda',
    condition: 'sessao-vencida',
    known: [HIDDEN_MENU, { triage: 'TRI-014', error: 'sessão vencida deveria levar ao login' }],
  }),
  async ({ page, isMobile }) => {
    const cnpj = await storeWithProduct(page)
    await reachPayment(page, isMobile, PRODUCT, PRICE_CENTS)
    await pay(page, 'Dinheiro')

    await expireSession(page)
    await closeButton(page).click()
    await expect(page.getByText('Entre na sua conta para continuar.')).toBeVisible()
    await checkAccessibility(page, 'nova venda, sessao vencida')
    expect(await writtenBySales(cnpj)).toEqual(NOTHING_SOLD)
    await expect
      .soft(page, 'sessão vencida deveria levar ao login com aviso')
      .toHaveURL(/\/login/u, { timeout: 5_000 })

    /* Entrando em outra aba, o carrinho desta continua valendo. */
    await logInAnotherTab(page, `e2e-${cnpj}@teste.local`)
    await closeSale(page)
    await oneCashSale(cnpj)
  },
)

test(
  'sessao vencida ao navegar: volta ao login e retorna a venda',
  cell({
    journey: 'primeira-venda',
    condition: 'sessao-vencida',
    known: [{ triage: 'TRI-014', error: 'login deveria avisar que a sessão venceu' }],
  }),
  async ({ page }) => {
    const cnpj = await storeWithProduct(page)
    await expireSession(page)

    await page.goto('/app/vendas/nova')
    await aceitarCookies(page)
    await expect(page).toHaveURL(/\/login\?proximo=%2Fapp%2Fvendas%2Fnova/u)
    await checkAccessibility(page, 'login depois de sessao vencida')
    await expect
      .soft(
        page.getByText(/sess(ão|ao) (venceu|expirou|encerr)/iu),
        'login deveria avisar que a sessão venceu',
      )
      .toBeVisible({ timeout: 2_000 })

    await page.getByLabel('E-mail ou telefone').fill(`e2e-${cnpj}@teste.local`)
    await page.getByLabel('Senha', { exact: true }).fill(SECRET)
    await page.getByRole('button', { name: 'Entrar' }).click()
    await expect(page).toHaveURL(/\/app\/vendas\/nova$/u, { timeout: 30_000 })
    expect(await writtenBySales(cnpj)).toEqual(NOTHING_SOLD)
  },
)

/* -------------------------------------------------------------------------- */
/* Duas abas                                                                  */
/* -------------------------------------------------------------------------- */

test(
  'o mesmo cadastro em duas abas cria uma conta so e avisa a segunda',
  cell({ journey: 'primeira-venda', condition: 'duas-abas' }),
  async ({ page, context }) => {
    const owner = newOwner()
    await openTerms(page, owner)
    const second = await context.newPage()
    await openTerms(second, owner)

    await submitAccount(page)
    await expect(accountCreated(page)).toBeVisible()

    await submitAccount(second)
    await expect(formAlert(second)).toContainText(/já tem cadastro|Já existe uma conta/u)
    await expect(second.getByRole('checkbox')).toBeChecked()
    await expect(second.getByText(owner.email)).toBeVisible()
    await checkAccessibility(second, 'cadastro, recusado na segunda aba')

    expect(await accountsOf(owner)).toEqual([{ companies: 1, users: 1 }])
  },
)

test(
  'primeira venda em duas abas grava as duas, sem uma apagar a outra',
  cell({ journey: 'primeira-venda', condition: 'duas-abas' }),
  async ({ page, context, isMobile }) => {
    const cnpj = await storeWithProduct(page)
    await reachPayment(page, isMobile, PRODUCT, PRICE_CENTS)
    const second = await context.newPage()
    await reachPayment(second, isMobile, PRODUCT, PRICE_CENTS)

    await pay(page, 'Dinheiro')
    await pay(second, 'Pix')
    await closeSale(page)
    await closeSale(second)

    expect(await salesOf(cnpj)).toEqual([
      { number: 1, gross: PRICE_CENTS, discount: 0, change: 0 },
      { number: 2, gross: PRICE_CENTS, discount: 0, change: 0 },
    ])
    expect(await paymentsOf(cnpj)).toEqual([
      { sale: 1, method: 'cash', amount: PRICE_CENTS, installments: null },
      { sale: 2, method: 'pix', amount: PRICE_CENTS, installments: null },
    ])
    expect(await stockOf(cnpj, PRODUCT)).toBe(3)
  },
)
