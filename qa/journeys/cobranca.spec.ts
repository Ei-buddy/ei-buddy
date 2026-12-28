import { aceitarCookies, produtoNovo } from '../../e2e/apoio'
import type { Page } from '@playwright/test'
import { checkAccessibility } from '../accessibility'
import { cell, expect, test, type KnownError } from '../campaign'
import {
  chargeDialog,
  chargePath,
  closeConversations,
  confirmSettle,
  decide,
  fakeWhatsApp,
  newDebt,
  newDebtor,
  newStore,
  notifyPayment,
  openReceivables,
  openWhatsAppButton,
  paymentLinksOf,
  seedPaymentLink,
  sendTogether,
  settleDialog,
  settlementsOf,
  settlePath,
  startCharge,
  startSettle,
  titleRow,
  titlesOf,
  typePartial,
  walletBalanceOf,
} from './billing-support'
import {
  HIDDEN_MENU,
  checkout,
  closeSale,
  countPosts,
  expireSession,
  holdPosts,
  logInAnotherTab,
  loseNextResponse,
  money,
  openCart,
  pickCustomer,
  productCard,
  toWallet,
} from './sales-support'

/**
 * Cobrar o cliente — NR-425: a divida, o envio da cobranca pelo WhatsApp da loja
 * e a baixa. Cada caso cria a propria loja.
 */
const CUSTOMER = 'Joana Devedora'
const DEBT = 'Fiado de dezembro'
const REPAIR = 'Conserto do portao'

const MAY_BE_RECORDED = 'A baixa pode já ter sido registrada.'

/* Os erros ja registrados, cada um com o trecho da mensagem que o teste da. */
const CHARGED_AFTER_REFUSAL: KnownError = {
  triage: 'TRI-037',
  error: 'conversa aberta para quem pediu para não receber',
}

/** A loja com quem ja autorizou mensagens e deve os titulos pedidos. */
async function debtor(page: Page, debts: [string, number][] = [[DEBT, 5000]]) {
  const store = await newStore(page)
  const customerId = await newDebtor(page, CUSTOMER, { decision: 'autorizou' })
  const titleIds: string[] = []
  for (const [description, amountCents] of debts) {
    titleIds.push(await newDebt(page, customerId, description, amountCents))
  }
  await openReceivables(page)
  await aceitarCookies(page)
  return { ...store, customerId, titleIds }
}

/** O que foi para o WhatsApp: o numero e o texto, no celular ou no computador. */
const messageIn = (url: URL) => ({
  phone: url.hostname === 'wa.me' ? url.pathname.slice(1) : url.searchParams.get('phone'),
  text: url.searchParams.get('text') ?? '',
})

const chargedBy = async (cnpj: string) => (await titlesOf(cnpj)).map((title) => title.chargedBy)

/** Manda a cobranca e espera o registro. No celular, a conversa toma o lugar da tela. */
async function sendCharge(page: Page, cnpj: string, opened: URL[]): Promise<void> {
  const before = opened.length
  await openWhatsAppButton(page, CUSTOMER).click()
  await expect.poll(() => opened.length).toBe(before + 1)
  await expect.poll(() => chargedBy(cnpj)).toContain('whatsapp_loja')
}

/* -------------------------------------------------------------------------- */
/* Caminho feliz                                                              */
/* -------------------------------------------------------------------------- */

test(
  'vende no fiado, cobra pelo WhatsApp com o valor certo e dá baixa',
  cell({ journey: 'cobranca', condition: 'caminho-feliz', known: [HIDDEN_MENU] }),
  async ({ page, isMobile }) => {
    const opened = await fakeWhatsApp(page)
    const store = await newStore(page)
    await produtoNovo(page.request, { description: 'Cafe 500g', salePriceCents: 2500, stock: 5 })
    const customerId = await newDebtor(page, CUSTOMER, { decision: 'autorizou' })
    const limit = await page.request.patch(`/api/clientes/${customerId}`, {
      data: { walletLimitCents: 10_000 },
    })
    expect(limit.ok(), await limit.text()).toBe(true)

    await pickCustomer(page, CUSTOMER)
    await productCard(page, 'Cafe 500g').click()
    await openCart(page, isMobile)
    await checkout(page, 2500).click()
    await toWallet(page)
    await closeSale(page)
    expect(await walletBalanceOf(customerId)).toBe(2500)

    await openReceivables(page)
    await checkAccessibility(page, 'contas a receber')
    await titleRow(page, CUSTOMER).getByRole('button', { name: 'Cobrar' }).click()
    const dialog = chargeDialog(page, CUSTOMER)
    await expect(dialog).toContainText('Quem fala é')
    await checkAccessibility(page, 'cobrança com a mensagem')
    await sendCharge(page, store.cnpj, opened)

    expect(opened[0]!.hostname).toBe(isMobile ? 'wa.me' : 'web.whatsapp.com')
    const message = messageIn(opened[0]!)
    expect(message.phone).toBe('5541988887777')
    expect(message.text).toContain(`Olá, ${CUSTOMER}!`)
    expect(message.text).toMatch(money(2500))
    if (!isMobile) {
      await expect(page.getByText(`Cobrança de ${CUSTOMER} registrada.`)).toBeVisible()
    }

    await closeConversations(page)
    await openReceivables(page)
    await expect(titleRow(page, CUSTOMER)).toContainText(
      /Cobrado hoje às \d{2}:\d{2} pelo WhatsApp da loja/u,
    )

    await titleRow(page, CUSTOMER).getByRole('button', { name: 'Baixar' }).click()
    await expect(settleDialog(page)).toContainText(money(2500))
    await checkAccessibility(page, 'baixa de recebimento')
    await confirmSettle(page).click()
    await expect(page.getByText(/Título quitado/u)).toBeVisible()

    expect(await titlesOf(store.cnpj)).toMatchObject([
      { amount: 2500, settled: 2500, status: 'settled', chargedBy: 'whatsapp_loja' },
    ])
    expect(await settlementsOf(store.cnpj)).toMatchObject([{ amount: 2500, method: 'pix' }])
    expect(await walletBalanceOf(customerId)).toBe(0)
    expect(opened).toHaveLength(1)
  },
)

test(
  'o pagamento do link quita os títulos, e o aviso repetido não baixa de novo',
  cell({ journey: 'cobranca', condition: 'caminho-feliz' }),
  async ({ page }) => {
    const store = await debtor(page, [
      [DEBT, 5000],
      [REPAIR, 3000],
    ])
    const [first, second] = store.titleIds as [string, string]
    const reference = await seedPaymentLink(store, store.customerId, [
      { receivableId: first, amountCents: 5000 },
      { receivableId: second, amountCents: 3000 },
    ])
    const paid = { reference, amountCents: 8000, eventId: `evt_${store.cnpj}` }

    expect(await notifyPayment(page, { ...paid, event: 'PAYMENT_CONFIRMED' })).toMatchObject({
      status: 200,
      body: { status: 'settled', titulosBaixados: 2 },
    })
    expect(await notifyPayment(page, { ...paid, event: 'PAYMENT_CONFIRMED' })).toMatchObject({
      status: 200,
      body: { repetido: true },
    })
    /* O provedor manda `CONFIRMED` e depois `RECEIVED`: outro aviso, mesmo dinheiro. */
    expect(await notifyPayment(page, { ...paid, eventId: `${paid.eventId}_2` })).toMatchObject({
      status: 200,
      body: { status: 'ignored', titulosBaixados: 0 },
    })

    expect(await settlementsOf(store.cnpj)).toEqual([
      { description: REPAIR, amount: 3000, method: 'pix' },
      { description: DEBT, amount: 5000, method: 'pix' },
    ])
    expect(await titlesOf(store.cnpj)).toMatchObject([
      { settled: 3000, status: 'settled' },
      { settled: 5000, status: 'settled' },
    ])
    expect(await paymentLinksOf(store.cnpj)).toEqual([{ status: 'paid', amount: 8000 }])

    await openReceivables(page)
    await page.getByRole('button', { name: 'Recebidos', exact: true }).click()
    await expect(titleRow(page, DEBT)).toContainText('baixado')
    await expect(titleRow(page, REPAIR)).toContainText('baixado')
  },
)

/* -------------------------------------------------------------------------- */
/* Dado invalido                                                              */
/* -------------------------------------------------------------------------- */

test(
  'quem não autorizou e quem pediu para não receber nunca recebem mensagem',
  cell({ journey: 'cobranca', condition: 'dado-invalido', known: [HIDDEN_MENU] }),
  async ({ page }) => {
    const opened = await fakeWhatsApp(page)
    const store = await newStore(page)
    const silent = await newDebtor(page, 'Ana Sem Aceite', { phone: '41988880001' })
    const refused = await newDebtor(page, 'Rui Recusou', {
      phone: '41988880002',
      decision: 'recusou',
    })
    await newDebt(page, silent, DEBT, 5000)
    await newDebt(page, refused, REPAIR, 3000)
    await openReceivables(page)
    await aceitarCookies(page)

    const cases = [
      { id: silent, name: 'Ana Sem Aceite', title: DEBT, reason: 'ainda não autorizou mensagens' },
      {
        id: refused,
        name: 'Rui Recusou',
        title: REPAIR,
        reason: 'pediu para não receber mensagens',
      },
    ]
    for (const { id, name, title, reason } of cases) {
      await startCharge(page, title)
      const dialog = chargeDialog(page, name)
      await expect(dialog.getByRole('alert')).toContainText(reason)
      await expect(openWhatsAppButton(page, name)).toHaveCount(0)
      await checkAccessibility(page, 'cobrança recusada')
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)

      /* O servidor tambem nao entrega a mensagem pronta. */
      const draft = await page.request.get(`/api/clientes/${id}/cobranca`)
      expect(draft.ok(), await draft.text()).toBe(false)
    }

    await page.goto(`/app/clientes/${refused}`)
    await expect(page.getByText('Este cliente pediu para não receber mensagens em')).toBeVisible()
    await checkAccessibility(page, 'ficha do cliente')
    await page.getByRole('button', { name: 'Cobrar no WhatsApp' }).click()
    await expect(chargeDialog(page, 'Rui Recusou').getByRole('alert')).toContainText(
      'pediu para não receber mensagens',
    )
    await expect(openWhatsAppButton(page, 'Rui Recusou')).toHaveCount(0)

    expect(opened, 'nenhuma conversa pode abrir').toEqual([])
    expect(await chargedBy(store.cnpj)).toEqual([null, null])
    expect(await paymentLinksOf(store.cnpj)).toEqual([])
  },
)

/* O pedido da pessoa vale desde que e registrado, ate ela autorizar de novo. */
test(
  'depois de pedir para não receber, o aceite de volta libera a cobrança',
  cell({ journey: 'cobranca', condition: 'dado-invalido' }),
  async ({ page }) => {
    const opened = await fakeWhatsApp(page)
    const store = await debtor(page)
    await decide(page, store.customerId, 'recusou')
    await startCharge(page, DEBT)
    await expect(openWhatsAppButton(page, CUSTOMER)).toHaveCount(0)
    await page.keyboard.press('Escape')

    await decide(page, store.customerId, 'autorizou')
    await startCharge(page, DEBT)
    await sendCharge(page, store.cnpj, opened)

    expect(messageIn(opened[0]!).text).toMatch(money(5000))
  },
)

test(
  'valor zero no lançamento e acima do saldo na baixa são recusados sem perder o digitado',
  cell({ journey: 'cobranca', condition: 'dado-invalido', known: [HIDDEN_MENU] }),
  async ({ page }) => {
    const store = await debtor(page)

    await page.getByRole('button', { name: 'Novo lançamento' }).first().click()
    const form = page.getByRole('dialog').filter({ hasText: 'Referente a' })
    await form.getByLabel('Referente a').fill('Servico avulso')
    await form.getByLabel('Data de vencimento').fill('2027-03-10')
    await form.getByLabel('Valor').fill('0')
    await form.getByRole('button', { name: 'Lançar título' }).click()
    await expect(form.getByRole('alert')).toContainText('Informe um valor maior que zero.')
    await expect(form.getByLabel('Referente a')).toHaveValue('Servico avulso')
    await checkAccessibility(page, 'novo lançamento')
    await page.keyboard.press('Escape')
    await expect(form).toHaveCount(0)

    await startSettle(page, DEBT)
    await typePartial(page, '999')
    await expect(settleDialog(page)).toContainText('Este valor passa do saldo em aberto')
    await expect(confirmSettle(page)).toBeDisabled()

    /* Pela api, sem a trava da tela. */
    const forced = await page.request.post(settlePath(store.titleIds[0]!), {
      data: { amountCents: 99_900, method: 'pix', settledOn: '2026-12-23' },
    })
    expect(forced.status(), await forced.text()).toBeGreaterThanOrEqual(400)

    expect(await titlesOf(store.cnpj)).toMatchObject([{ settled: 0, status: 'open' }])
    expect(await settlementsOf(store.cnpj)).toEqual([])
  },
)

test(
  'aviso de pagamento sem o segredo certo não baixa nada',
  cell({ journey: 'cobranca', condition: 'dado-invalido' }),
  async ({ page }) => {
    const store = await debtor(page)
    const reference = await seedPaymentLink(store, store.customerId, [
      { receivableId: store.titleIds[0]!, amountCents: 5000 },
    ])

    const forged = await notifyPayment(page, { reference, amountCents: 5000, token: 'outro' })

    expect(forged.status).toBe(401)
    expect(await settlementsOf(store.cnpj)).toEqual([])
    expect(await paymentLinksOf(store.cnpj)).toEqual([{ status: 'pending', amount: 5000 }])
    await openReceivables(page)
    await expect(titleRow(page, DEBT).getByRole('button', { name: 'Baixar' })).toBeVisible()
  },
)

/* -------------------------------------------------------------------------- */
/* Provedor fora                                                              */
/* -------------------------------------------------------------------------- */

test(
  'WhatsApp fora do ar: a dívida continua e dá para cobrar de novo',
  cell({ journey: 'cobranca', condition: 'provedor-fora' }),
  async ({ page }) => {
    const opened = await fakeWhatsApp(page, 503)
    const store = await debtor(page)

    await startCharge(page, DEBT)
    await sendCharge(page, store.cnpj, opened)
    await closeConversations(page)

    await openReceivables(page)
    await expect(titleRow(page, DEBT)).toContainText('Cobrado hoje')
    expect(await titlesOf(store.cnpj)).toMatchObject([{ settled: 0, status: 'open' }])
    expect(await settlementsOf(store.cnpj)).toEqual([])

    await startCharge(page, DEBT)
    await expect(chargeDialog(page, CUSTOMER)).toContainText('Cobrado hoje')
    await sendCharge(page, store.cnpj, opened)
    expect(messageIn(opened[1]!).text).toMatch(money(5000))
  },
)

test(
  'o aviso do pagamento chega atrasado, depois de uma baixa à mão',
  cell({ journey: 'cobranca', condition: 'provedor-fora' }),
  async ({ page }) => {
    const store = await debtor(page, [
      [DEBT, 5000],
      [REPAIR, 3000],
    ])
    const [first, second] = store.titleIds as [string, string]
    const reference = await seedPaymentLink(store, store.customerId, [
      { receivableId: first, amountCents: 5000 },
      { receivableId: second, amountCents: 3000 },
    ])

    /* O cliente pagou o link, o aviso nao veio, e a lojista baixou um titulo. */
    await startSettle(page, DEBT)
    await confirmSettle(page).click()
    await expect(page.getByText(/Título quitado/u)).toBeVisible()

    const late = await notifyPayment(page, { reference, amountCents: 8000 })

    expect(late.status, 'o provedor repetiria um aviso recusado').toBe(200)
    expect(
      (await titlesOf(store.cnpj)).map((title) => title.status),
      'o outro título pago pelo link não pode continuar em aberto',
    ).toEqual(['settled', 'settled'])
    expect(
      (await settlementsOf(store.cnpj)).filter((s) => s.description === DEBT),
      'o título baixado à mão não pode entrar de novo',
    ).toHaveLength(1)

    /* A lojista descobre que aquele titulo tambem foi pago pelo link. */
    await page.goto('/app/auditoria')
    await page.getByRole('link', { name: /^Sistema EiBuddy/u }).click()
    await expect(page.getByRole('heading', { name: 'Sistema EiBuddy' })).toBeVisible()
    for (const fields of await page.locator('details > summary').all()) await fields.click()
    await expect(page.getByText(/O cliente pagou R\$\s50,00 deste título pelo link/u)).toBeVisible()
  },
)

/* -------------------------------------------------------------------------- */
/* Internet lenta                                                             */
/* -------------------------------------------------------------------------- */

test(
  'com a internet lenta, a mensagem e a baixa esperam e gravam uma vez',
  cell({ journey: 'cobranca', condition: 'internet-lenta' }),
  async ({ page }) => {
    const opened = await fakeWhatsApp(page)
    const store = await debtor(page)

    let release = () => {}
    const released = new Promise<void>((resolve) => (release = resolve))
    const draft = (url: URL) => url.pathname === `/api/clientes/${store.customerId}/cobranca`
    await page.route(draft, async (route) => {
      await released
      await route.continue()
    })
    await startCharge(page, DEBT)
    await expect(chargeDialog(page, CUSTOMER)).toBeVisible()
    await expect(openWhatsAppButton(page, CUSTOMER)).toHaveCount(0)
    release()
    await sendCharge(page, store.cnpj, opened)
    await closeConversations(page)

    await openReceivables(page)
    const held = await holdPosts(page, settlePath(store.titleIds[0]!))
    await startSettle(page, DEBT)
    await confirmSettle(page).click()
    await expect(confirmSettle(page)).toBeDisabled()
    await expect(confirmSettle(page)).toHaveText(/Registrando/u)
    await page.keyboard.press('Escape')
    await expect(settleDialog(page)).toBeVisible()
    held.release()
    await expect(page.getByText(/Título quitado/u)).toBeVisible()

    expect(held.sent()).toBe(1)
    expect(await settlementsOf(store.cnpj)).toMatchObject([{ amount: 5000 }])
  },
)

test(
  'a resposta da baixa parcial se perde e a pessoa tenta de novo',
  cell({ journey: 'cobranca', condition: 'internet-lenta', known: [HIDDEN_MENU] }),
  async ({ page }) => {
    const store = await debtor(page)
    await loseNextResponse(page, settlePath(store.titleIds[0]!))

    await startSettle(page, DEBT)
    await typePartial(page, '20')
    await confirmSettle(page).click()
    await expect(settleDialog(page).getByRole('alert')).toContainText(MAY_BE_RECORDED)
    await expect(settleDialog(page).getByLabel('Valor recebido agora')).toHaveValue(/20/u)
    await checkAccessibility(page, 'baixa sem conexão')
    await confirmSettle(page).click()
    await expect(settleDialog(page)).toHaveCount(0)

    expect(
      (await settlementsOf(store.cnpj)).map((s) => s.amount),
      'a mesma baixa parcial entrou duas vezes',
    ).toEqual([2000])
    expect(await titlesOf(store.cnpj)).toMatchObject([{ settled: 2000 }])
    expect(await walletBalanceOf(store.customerId)).toBe(3000)
  },
)

test(
  'a resposta se perde e a pessoa muda o valor: a tela diz o que já entrou',
  cell({ journey: 'cobranca', condition: 'internet-lenta', known: [HIDDEN_MENU] }),
  async ({ page }) => {
    const store = await debtor(page)
    await loseNextResponse(page, settlePath(store.titleIds[0]!))

    await startSettle(page, DEBT)
    await typePartial(page, '20')
    await confirmSettle(page).click()
    await expect(settleDialog(page).getByRole('alert')).toContainText(MAY_BE_RECORDED)
    await typePartial(page, '30')
    await confirmSettle(page).click()

    await expect(settleDialog(page).getByRole('alert')).toContainText('já tinha sido registrada')
    await expect(settleDialog(page)).toContainText('Este valor quita o título')
    await checkAccessibility(page, 'baixa que já tinha entrado')
    expect((await settlementsOf(store.cnpj)).map((s) => s.amount)).toEqual([2000])

    /* Avisada, ela confirma o resto: agora e outra baixa. */
    await confirmSettle(page).click()
    await expect(page.getByText(/Título quitado/u)).toBeVisible()
    expect((await settlementsOf(store.cnpj)).map((s) => s.amount)).toEqual([2000, 3000])
  },
)

test(
  'a resposta da baixa total se perde e tentar de novo não baixa outra vez',
  cell({ journey: 'cobranca', condition: 'internet-lenta' }),
  async ({ page }) => {
    const store = await debtor(page)
    await loseNextResponse(page, settlePath(store.titleIds[0]!))

    await startSettle(page, DEBT)
    await confirmSettle(page).click()
    await expect(settleDialog(page).getByRole('alert')).toContainText(MAY_BE_RECORDED)
    await confirmSettle(page).click()
    /* A mesma tentativa: o servidor devolve a baixa que ja tinha entrado. */
    await expect(page.getByText(/Título quitado/u)).toBeVisible()
    await expect(settleDialog(page)).toHaveCount(0)

    expect(await settlementsOf(store.cnpj)).toMatchObject([{ amount: 5000 }])
    await openReceivables(page)
    await page.getByRole('button', { name: 'Recebidos', exact: true }).click()
    await expect(titleRow(page, DEBT)).toContainText('baixado')
  },
)

/* -------------------------------------------------------------------------- */
/* Clique duplo                                                               */
/* -------------------------------------------------------------------------- */

test(
  'clique duplo em lançar, cobrar e baixar grava uma coisa de cada',
  cell({ journey: 'cobranca', condition: 'clique-duplo' }),
  async ({ page }) => {
    const opened = await fakeWhatsApp(page)
    const store = await debtor(page)

    await page.getByRole('button', { name: 'Novo lançamento' }).first().click()
    const form = page.getByRole('dialog').filter({ hasText: 'Referente a' })
    await form.getByLabel('Referente a').fill(REPAIR)
    await form.getByLabel('Data de vencimento').fill('2027-03-10')
    await form.getByLabel('Valor').fill('30')
    await form.getByRole('button', { name: 'Lançar título' }).dblclick()
    await expect(titleRow(page, REPAIR)).toBeVisible()

    const charges = countPosts(page, chargePath(store.customerId))
    await startCharge(page, DEBT)
    await openWhatsAppButton(page, CUSTOMER).dblclick()
    await expect.poll(() => chargedBy(store.cnpj)).toContain('whatsapp_loja')
    await expect.poll(() => opened.length).toBe(1)
    expect(charges()).toBe(1)
    await closeConversations(page)

    await openReceivables(page)
    const settlements = countPosts(page, settlePath(store.titleIds[0]!))
    await startSettle(page, DEBT)
    await typePartial(page, '20')
    await confirmSettle(page).dblclick()
    await expect(settleDialog(page)).toHaveCount(0)
    expect(settlements()).toBe(1)

    expect(await settlementsOf(store.cnpj)).toMatchObject([{ description: DEBT, amount: 2000 }])
    expect(await titlesOf(store.cnpj)).toMatchObject([
      { description: REPAIR, amount: 3000, settled: 0 },
      { description: DEBT, settled: 2000, status: 'partially_settled' },
    ])
  },
)

test(
  'o mesmo aviso de pagamento chega duas vezes no mesmo instante',
  cell({ journey: 'cobranca', condition: 'clique-duplo' }),
  async ({ page }) => {
    const store = await debtor(page)
    const title = store.titleIds[0]!
    const reference = await seedPaymentLink(store, store.customerId, [
      { receivableId: title, amountCents: 5000 },
    ])
    const paid = { reference, amountCents: 5000, eventId: `evt_${store.cnpj}` }

    const answers = await sendTogether(store, title, () =>
      Promise.all([notifyPayment(page, paid), notifyPayment(page, paid)]),
    )
    expect(answers.map((answer) => answer.status)).toEqual([200, 200])

    expect(await titlesOf(store.cnpj)).toMatchObject([{ settled: 5000, status: 'settled' }])
    expect(
      (await settlementsOf(store.cnpj)).map((s) => s.amount),
      'o mesmo pagamento entrou duas vezes',
    ).toEqual([5000])
  },
)

/* -------------------------------------------------------------------------- */
/* Sessao vencida                                                             */
/* -------------------------------------------------------------------------- */

test(
  'a sessão vence com a baixa preenchida: entra de novo e confirma o que digitou',
  cell({ journey: 'cobranca', condition: 'sessao-vencida' }),
  async ({ page }) => {
    const store = await debtor(page)
    await startSettle(page, DEBT)
    await typePartial(page, '20')
    await expireSession(page)

    await confirmSettle(page).click()
    await expect(settleDialog(page).getByRole('alert')).toContainText(
      'Entre na sua conta para continuar.',
    )
    expect(await settlementsOf(store.cnpj)).toEqual([])

    await logInAnotherTab(page, store.email)
    await expect(settleDialog(page).getByLabel('Valor recebido agora')).toHaveValue(/20/u)
    await confirmSettle(page).click()
    await expect(settleDialog(page)).toHaveCount(0)
    expect(await settlementsOf(store.cnpj)).toMatchObject([{ amount: 2000 }])
  },
)

test(
  'a sessão vence com a cobrança aberta: nada fica registrado sem a pessoa saber',
  cell({ journey: 'cobranca', condition: 'sessao-vencida' }),
  async ({ page, isMobile }) => {
    const opened = await fakeWhatsApp(page)
    const store = await debtor(page)
    await startCharge(page, DEBT)
    await expect(openWhatsAppButton(page, CUSTOMER)).toBeVisible()
    await expireSession(page)

    /* A resposta e lida aqui porque, no celular, a tela sai antes de ela chegar. */
    let answeredWith = 0
    await page.route(
      (url) => url.pathname === chargePath(store.customerId),
      async (route) => {
        const answer = await route.fetch()
        answeredWith = answer.status()
        await route.fulfill({ response: answer }).catch(() => {})
      },
    )

    await openWhatsAppButton(page, CUSTOMER).click()
    await expect.poll(() => opened.length).toBe(1)
    await expect.poll(() => answeredWith).toBe(401)

    /* No celular a conversa toma o lugar da tela, e o aviso nao tem onde aparecer. */
    if (!isMobile) {
      await expect(chargeDialog(page, CUSTOMER).getByRole('alert')).toContainText(
        'a cobrança não ficou registrada',
      )
    }
    expect(await chargedBy(store.cnpj)).toEqual([null])

    await closeConversations(page)
    await page.goto('/app/financeiro/contas-a-receber')
    await expect(page).toHaveURL(/\/login/u)
  },
)

/* -------------------------------------------------------------------------- */
/* Duas abas                                                                  */
/* -------------------------------------------------------------------------- */

async function secondTab(page: Page): Promise<Page> {
  const tab = await page.context().newPage()
  await openReceivables(tab)
  return tab
}

test(
  'as duas abas baixam o mesmo título, uma depois da outra',
  cell({ journey: 'cobranca', condition: 'duas-abas' }),
  async ({ page }) => {
    const store = await debtor(page)
    const other = await secondTab(page)
    await startSettle(page, DEBT)
    await startSettle(other, DEBT)

    await confirmSettle(page).click()
    await expect(page.getByText(/Título quitado/u)).toBeVisible()
    await confirmSettle(other).click()
    await expect(settleDialog(other).getByRole('alert')).toContainText(
      'Este título já está quitado.',
    )

    expect(await settlementsOf(store.cnpj)).toMatchObject([{ amount: 5000 }])
    expect(await titlesOf(store.cnpj)).toMatchObject([{ settled: 5000, status: 'settled' }])
  },
)

test(
  'as duas abas confirmam a baixa no mesmo instante',
  cell({ journey: 'cobranca', condition: 'duas-abas' }),
  async ({ page }) => {
    const store = await debtor(page)
    const other = await secondTab(page)
    await startSettle(page, DEBT)
    await startSettle(other, DEBT)

    await sendTogether(store, store.titleIds[0]!, async () => {
      await confirmSettle(page).click()
      await confirmSettle(other).click()
    })
    await expect.poll(() => settleDialog(page).getByText('Registrando').count()).toBe(0)
    await expect.poll(() => settleDialog(other).getByText('Registrando').count()).toBe(0)

    expect(
      (await settlementsOf(store.cnpj)).map((s) => s.amount),
      'o mesmo pagamento entrou duas vezes',
    ).toEqual([5000])
  },
)

test(
  'o cliente pede para não receber numa aba, com a cobrança aberta na outra',
  cell({
    journey: 'cobranca',
    condition: 'duas-abas',
    known: [CHARGED_AFTER_REFUSAL],
  }),
  async ({ page }) => {
    const opened = await fakeWhatsApp(page)
    const store = await debtor(page)
    await startCharge(page, DEBT)
    await expect(openWhatsAppButton(page, CUSTOMER)).toBeVisible()

    const other = await page.context().newPage()
    await other.goto(`/app/clientes/${store.customerId}`)
    await other.getByRole('button', { name: 'O cliente pediu para não receber' }).click()
    await expect(other.getByText('Este cliente pediu para não receber mensagens em')).toBeVisible()
    await other.close()

    await openWhatsAppButton(page, CUSTOMER).click()
    await expect
      .poll(
        async () => opened.length + (await chargeDialog(page, CUSTOMER).getByRole('alert').count()),
      )
      .toBeGreaterThan(0)

    expect.soft(opened.length, 'conversa aberta para quem pediu para não receber').toBe(0)
    expect(
      await chargedBy(store.cnpj),
      'conversa aberta para quem pediu para não receber: ficou registrada como cobrada',
    ).toEqual([null])
  },
)
