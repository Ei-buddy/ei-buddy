import {
  connectProviderFaults,
  type ProviderFaultsControl,
} from '@na-regua/provider-faults/control'
import type { Page } from '@playwright/test'
import { nextSecond } from '../../apps/api/src/e2e/next-second'
import { newMessageId } from '../../packages/whatsapp/src/fake-meta/webhook-payload'
import { produtoNovo } from '../../e2e/apoio'
import { checkAccessibility } from '../accessibility'
import { cell, expect, type KnownError } from '../campaign'
import { query } from '../database'
import { newDebt, newDebtor, type Store } from './billing-support'
import {
  COFFEE,
  MESSAGES_PATH,
  ask,
  bubbles,
  confirm,
  confirmButtons,
  declineButtons,
  expireProposal,
  hasArrived,
  lastReply,
  messageField,
  openAssistant,
  ownerPhone,
  proposalsOf,
  proposeSale,
  receivedBy,
  sendButton,
  soldBy,
  storeWithCoffee,
  test,
  thinking,
  writeOnWhatsApp,
} from './buddy-support'
import {
  HIDDEN_MENU,
  countPosts,
  expireSession,
  holdPosts,
  logInAnotherTab,
  loseNextResponse,
} from './sales-support'

/**
 * Conversar com o Buddy — NR-427, no site e no WhatsApp. Cada caso cria a propria
 * loja e confere no banco que nada foi gravado sem aceite.
 */
const MUG = 'Caneca Azul'
const DEBTOR = 'Joana Devedora'
const DEBTOR_PHONE = '41988887777'

const FAILED = /não consegui responder agora/iu
const PROPOSAL = 'Posso?'
const TWO_COFFEES = { product: COFFEE, quantity: 2, gross: 5000 }

/* Os erros ja registrados, cada um com o trecho da mensagem que o teste da. */
const TAP_IGNORED: KnownError = {
  triage: 'TRI-054',
  error: 'o toque no botão deveria valer como resposta',
}

const totalIsTheProposed = (reply: string) =>
  expect(reply, 'o total confirmado é o proposto').toContain('R$ 50,00')

const nothingSold = async ({ cnpj }: Store) => expect(await soldBy(cnpj)).toEqual([])

const soldOnce = async ({ cnpj }: Store) => expect(await soldBy(cnpj)).toEqual([TWO_COFFEES])

const decisionsOf = async ({ cnpj }: Store) =>
  (await proposalsOf(cnpj)).map(({ decision }) => decision)

/** Quem deve, ja autorizou mensagens, e tem um titulo em aberto. */
async function storeWithDebtor(page: Page): Promise<Store> {
  const store = await storeWithCoffee(page)
  const id = await newDebtor(page, DEBTOR, { phone: DEBTOR_PHONE, decision: 'autorizou' })
  await newDebt(page, id, 'Fiado de dezembro', 5000)
  return store
}

const paymentLinksOf = ({ companyId }: Store) =>
  query<{ url: string | null }>(
    `select checkout_url as url from customer_charges
      where company_id = $1 and deleted_at is null`,
    [companyId],
  )

/* -------------------------------------------------------------------------- */
/* Caminho feliz                                                              */
/* -------------------------------------------------------------------------- */

test(
  'site: pergunta, propõe e só vende depois do aceite',
  cell({ journey: 'buddy', condition: 'caminho-feliz', known: [HIDDEN_MENU] }),
  async ({ page }) => {
    const store = await storeWithCoffee(page)
    await openAssistant(page)
    await checkAccessibility(page, 'assistente vazio')

    expect(await ask(page, `quanto tenho de ${COFFEE}?`)).toContain('10 un. no estoque')
    expect(await proposeSale(page, 2)).toContain('R$ 50,00')
    await checkAccessibility(page, 'assistente com proposta')
    await nothingSold(store)

    const reply = await confirm(page)
    expect(reply).toContain('venda nº 1 registrada')
    await soldOnce(store)
    expect(await proposalsOf(store.cnpj)).toEqual([
      { channel: 'app', action: 'create_sale', decision: 'accepted' },
    ])
    totalIsTheProposed(reply)
  },
)

test(
  'WhatsApp: "não" não grava, e "pode" grava uma vez',
  cell({ journey: 'buddy', condition: 'caminho-feliz' }),
  async ({ page, whatsApp }) => {
    const store = await storeWithCoffee(page)
    const order = `vende 2 ${COFFEE} no pix`

    const first = await writeOnWhatsApp(whatsApp, store, order)
    expect(first.replies).toEqual([expect.stringContaining(PROPOSAL)])
    await writeOnWhatsApp(whatsApp, store, 'não')
    await nothingSold(store)
    expect(await decisionsOf(store)).toEqual(['rejected'])

    await writeOnWhatsApp(whatsApp, store, order)
    await nothingSold(store)
    const { replies } = await writeOnWhatsApp(whatsApp, store, 'pode')
    expect(replies).toEqual([expect.stringContaining('venda nº 1 registrada')])
    await soldOnce(store)
    totalIsTheProposed(replies.join())
  },
)

test(
  'WhatsApp: toque em botão vale como resposta',
  cell({ journey: 'buddy', condition: 'caminho-feliz', known: [TAP_IGNORED] }),
  async ({ page, whatsApp }) => {
    const store = await storeWithCoffee(page)
    await writeOnWhatsApp(whatsApp, store, `vende 2 ${COFFEE} no pix`)

    const { status } = await whatsApp.sendBatch([
      {
        from: ownerPhone(store),
        reply: { type: 'button_reply', id: 'aceitar', title: 'Pode' },
        inReplyTo: whatsApp.sent.at(-1)!.id,
      },
    ])
    expect(status).toBe(200)
    expect.soft(await soldBy(store.cnpj), TAP_IGNORED.error).toEqual([TWO_COFFEES])
  },
)

const chargeMarksOf = ({ cnpj }: Store) =>
  query<{ at: Date | null; channel: string | null }>(
    `select r.last_charged_at as at, r.last_charge_channel as channel
       from receivables r join companies c on c.id = r.company_id
      where c.cnpj = $1`,
    [cnpj],
  )

test(
  'site: cobrança aceita cria o link e diz que quem manda a mensagem é a loja',
  cell({ journey: 'buddy', condition: 'caminho-feliz' }),
  async ({ page, whatsApp }) => {
    const store = await storeWithDebtor(page)
    await openAssistant(page)
    expect(await ask(page, `cobra ${DEBTOR}`)).toContain('quem manda é você')
    expect(await paymentLinksOf(store)).toEqual([])

    const reply = await confirm(page)
    const [link] = await paymentLinksOf(store)
    expect(link).toEqual({ url: expect.any(String) })
    expect(reply).toContain(link!.url)
    expect(reply).toMatch(/cobrança de R\$ 50,00 .* não foi enviada/u)
    expect(reply).toMatch(/Contas a receber.*toque em Cobrar/u)

    /* Nada saiu, e a loja nao ve o titulo como cobrado. */
    expect(whatsApp.sent.filter(({ to }) => to.endsWith(DEBTOR_PHONE))).toEqual([])
    expect(await chargeMarksOf(store)).toEqual([{ at: null, channel: null }])
  },
)

/* -------------------------------------------------------------------------- */
/* Dado invalido                                                              */
/* -------------------------------------------------------------------------- */

test(
  'site: produto que não existe e aceite com ressalva não gravam',
  cell({ journey: 'buddy', condition: 'dado-invalido' }),
  async ({ page }) => {
    const store = await storeWithCoffee(page)
    await openAssistant(page)
    await expect(sendButton(page)).toBeDisabled()

    expect(await ask(page, 'vende 2 Produto Inexistente no pix')).not.toContain(PROPOSAL)
    await expect(confirmButtons(page)).toHaveCount(0)

    for (const answer of ['pode, mas no dinheiro', 'sim, 3 unidades', 'pode ser amanhã?']) {
      await proposeSale(page, 2)
      await ask(page, answer)
      await nothingSold(store)
    }
  },
)

test(
  'site: produto com parêntese no nome é vendido',
  cell({ journey: 'buddy', condition: 'dado-invalido' }),
  async ({ page }) => {
    const name = 'Cafe (pacote 500g)'
    const { cnpj } = await storeWithCoffee(page, name)
    await openAssistant(page)
    await proposeSale(page, 2, name)
    await confirm(page)
    expect(await soldBy(cnpj), 'nome com parêntese deveria ser vendido').toEqual([
      { product: name, quantity: 2, gross: 5000 },
    ])
  },
)

/* -------------------------------------------------------------------------- */
/* Provedor fora do ar                                                        */
/* -------------------------------------------------------------------------- */

test(
  'site: com o modelo fora, avisa, não grava, e volta a atender',
  cell({ journey: 'buddy', condition: 'provedor-fora', known: [HIDDEN_MENU] }),
  async ({ page, model }) => {
    const store = await storeWithCoffee(page)
    await openAssistant(page)
    await model.become('down')
    expect(await ask(page, `vende 2 ${COFFEE} no pix`)).toMatch(FAILED)
    expect(await model.affected()).toBeGreaterThan(0)
    await checkAccessibility(page, 'assistente com o modelo fora')
    expect(await proposalsOf(store.cnpj)).toEqual([])

    await model.become('up')
    await proposeSale(page, 2)
    await nothingSold(store)
    await confirm(page)
    await soldOnce(store)
  },
)

test(
  'site: o modelo cai logo depois de gravar a venda',
  cell({ journey: 'buddy', condition: 'provedor-fora' }),
  async ({ page, model }) => {
    const store = await storeWithCoffee(page)
    await openAssistant(page)
    await proposeSale(page, 2)
    await model.become('down-after-tool')
    const reply = await confirm(page)
    expect(await model.affected()).toBeGreaterThan(0)
    await soldOnce(store)

    expect(reply).not.toMatch(FAILED)
    expect(reply).toContain('ficou registrado')

    /* Os botoes sumiram no toque: quem insiste escreve. */
    await model.become('up')
    await expect(confirmButtons(page)).toHaveCount(0)
    await ask(page, 'sim')
    await soldOnce(store)
  },
)

test(
  'WhatsApp: o modelo cai logo depois de gravar a venda',
  cell({ journey: 'buddy', condition: 'provedor-fora' }),
  async ({ page, model, whatsApp }) => {
    const store = await storeWithCoffee(page)
    await writeOnWhatsApp(whatsApp, store, `vende 2 ${COFFEE} no pix`)
    await model.become('down-after-tool')
    const { replies } = await writeOnWhatsApp(whatsApp, store, 'pode')
    expect(await model.affected()).toBeGreaterThan(0)
    await soldOnce(store)
    expect(replies.join()).not.toMatch(FAILED)
    expect(replies.join()).toContain('ficou registrado')
  },
)

test(
  'WhatsApp: aceite de uma proposta que não foi entregue não grava',
  cell({ journey: 'buddy', condition: 'provedor-fora' }),
  async ({ page, whatsApp }) => {
    const store = await storeWithCoffee(page)
    await whatsApp.goDown()
    const { status } = await writeOnWhatsApp(whatsApp, store, `vende 2 ${COFFEE} no pix`)
    expect(status, 'a falha no envio pede a reentrega').toBeGreaterThanOrEqual(500)
    await whatsApp.comeBack()
    expect(receivedBy(whatsApp, store)).toEqual([])

    await writeOnWhatsApp(whatsApp, store, 'ok')
    await nothingSold(store)
  },
)

test.describe('cobrança com o pagamento fora', () => {
  let providers: ProviderFaultsControl | undefined

  test.afterEach(async () => {
    await providers?.close()
    providers = undefined
  })

  test(
    'site: a cobrança sem link avisa a lojista',
    cell({ journey: 'buddy', condition: 'provedor-fora' }),
    async ({ page }) => {
      const store = await storeWithDebtor(page)
      providers = await connectProviderFaults()
      await providers.goDown('payments', store.companyId)
      await openAssistant(page)
      await ask(page, `cobra ${DEBTOR}`)
      const reply = await confirm(page)
      expect(await providers.hits('payments', store.companyId)).toBeGreaterThan(0)
      expect((await paymentLinksOf(store)).filter(({ url }) => url !== null)).toEqual([])
      expect(reply).toMatch(/sem link de pagamento/iu)
      expect(reply).toMatch(/não foi enviada/u)
    },
  )
})

/* -------------------------------------------------------------------------- */
/* Internet lenta                                                             */
/* -------------------------------------------------------------------------- */

test(
  'site: na internet lenta, mostra que está pensando e manda uma vez',
  cell({ journey: 'buddy', condition: 'internet-lenta', known: [HIDDEN_MENU] }),
  async ({ page }) => {
    const store = await storeWithCoffee(page)
    await openAssistant(page)
    const slow = await holdPosts(page, MESSAGES_PATH)

    await messageField(page).fill(`vende 2 ${COFFEE} no pix`)
    await sendButton(page).click()
    await expect(thinking(page)).toBeVisible()
    await checkAccessibility(page, 'assistente pensando')
    await messageField(page).fill('pode')
    await messageField(page).press('Enter')
    await expect(sendButton(page)).toBeDisabled()
    expect(slow.sent()).toBe(1)

    slow.release()
    await expect(confirmButtons(page)).toHaveCount(1)
    await nothingSold(store)
    await confirm(page)
    await soldOnce(store)
  },
)

test(
  'site: a resposta do aceite se perde, e confirmar de novo não vende outra vez',
  cell({ journey: 'buddy', condition: 'internet-lenta' }),
  async ({ page }) => {
    const store = await storeWithCoffee(page)
    await openAssistant(page)
    await proposeSale(page, 2)
    await loseNextResponse(page, MESSAGES_PATH)

    expect(await confirm(page)).toContain('Sem conexão')
    await soldOnce(store)
    await confirm(page)
    await soldOnce(store)
  },
)

test(
  'site: a proposta se perde na volta, e "pode" às cegas não grava',
  cell({ journey: 'buddy', condition: 'internet-lenta' }),
  async ({ page }) => {
    const store = await storeWithCoffee(page)
    await openAssistant(page)
    await loseNextResponse(page, MESSAGES_PATH)
    expect(await ask(page, `vende 2 ${COFFEE} no pix`)).toContain('Sem conexão')

    expect(await ask(page, 'pode')).toContain(COFFEE)
    await nothingSold(store)
    await ask(page, 'pode')
    await soldOnce(store)
  },
)

test(
  'site: depois de recarregar a página, "pode" às cegas não grava',
  cell({ journey: 'buddy', condition: 'internet-lenta' }),
  async ({ page }) => {
    const store = await storeWithCoffee(page)
    await openAssistant(page)
    await proposeSale(page, 2)
    await page.reload()
    await expect(messageField(page)).toBeVisible()

    expect(await ask(page, 'pode')).toContain(COFFEE)
    await nothingSold(store)
    await confirm(page)
    await soldOnce(store)
  },
)

test(
  'site: a espera acaba antes de o Buddy terminar o aceite',
  cell({ journey: 'buddy', condition: 'internet-lenta' }),
  async ({ page, model }) => {
    const store = await storeWithCoffee(page)
    await openAssistant(page)
    await proposeSale(page, 2)
    await model.become('held')
    const before = await bubbles(page).count()
    await confirmButtons(page).click()
    await expect.poll(() => model.affected()).toBeGreaterThan(0)

    /* A tela desiste em 45 s; o servidor continua. */
    await expect(thinking(page)).toHaveCount(0, { timeout: 60_000 })
    const reply = await lastReply(page, before)
    await nothingSold(store)
    await model.become('up')
    await expect.poll(() => soldBy(store.cnpj)).toEqual([TWO_COFFEES])
    expect(reply).toContain('Não sei se a sua resposta chegou')

    await confirm(page)
    await soldOnce(store)
  },
)

test(
  'WhatsApp: aceite escrito antes de a proposta chegar não grava',
  cell({ journey: 'buddy', condition: 'internet-lenta' }),
  async ({ page, model, whatsApp }) => {
    const store = await storeWithCoffee(page)
    const from = ownerPhone(store)
    await model.become('held')
    const order = whatsApp.sendText({ from, text: `vende 2 ${COFFEE} no pix` })
    await expect.poll(() => model.affected()).toBeGreaterThan(0)

    const id = newMessageId()
    const early = whatsApp.sendText({ from, text: 'pode', id })
    await expect.poll(() => hasArrived(id)).toBe(true)
    expect(receivedBy(whatsApp, store)).toEqual([])

    await model.become('up')
    await Promise.all([order, early])
    expect(receivedBy(whatsApp, store)[0]).toContain(PROPOSAL)
    await nothingSold(store)
  },
)

/* -------------------------------------------------------------------------- */
/* Clique duplo                                                               */
/* -------------------------------------------------------------------------- */

test(
  'site: clique duplo em Enviar e em Confirmar vale por um',
  cell({ journey: 'buddy', condition: 'clique-duplo' }),
  async ({ page }) => {
    const store = await storeWithCoffee(page)
    await openAssistant(page)
    const posts = countPosts(page, MESSAGES_PATH)

    await messageField(page).fill(`vende 2 ${COFFEE} no pix`)
    await sendButton(page).dblclick()
    await expect(confirmButtons(page)).toHaveCount(1)
    expect(posts()).toBe(1)
    await nothingSold(store)

    const before = await bubbles(page).count()
    await confirmButtons(page).dblclick()
    expect(await lastReply(page, before)).toContain('venda nº 1 registrada')
    expect(posts()).toBe(2)
    await soldOnce(store)
  },
)

test(
  'WhatsApp: "pode" repetido e reentregue vende uma vez',
  cell({ journey: 'buddy', condition: 'clique-duplo' }),
  async ({ page, whatsApp }) => {
    const store = await storeWithCoffee(page)
    const from = ownerPhone(store)
    await writeOnWhatsApp(whatsApp, store, `vende 2 ${COFFEE} no pix`)
    await nextSecond()
    const [first] = await Promise.all([
      whatsApp.sendText({ from, text: 'pode' }),
      whatsApp.sendText({ from, text: 'pode' }),
    ])
    await soldOnce(store)
    await whatsApp.redeliver(first.messageId)
    await soldOnce(store)
  },
)

/* -------------------------------------------------------------------------- */
/* Sessao vencida                                                             */
/* -------------------------------------------------------------------------- */

test(
  'site: sessão vencida no aceite não grava, e vale depois de entrar',
  cell({
    journey: 'buddy',
    condition: 'sessao-vencida',
    known: [HIDDEN_MENU, { triage: 'TRI-014', error: 'sessão vencida deveria levar ao login' }],
  }),
  async ({ page }) => {
    const store = await storeWithCoffee(page)
    await openAssistant(page)
    await proposeSale(page, 2)

    await expireSession(page)
    expect(await confirm(page)).toContain('Entre na sua conta para continuar.')
    await checkAccessibility(page, 'assistente, sessao vencida')
    await nothingSold(store)
    await expect
      .soft(page, 'sessão vencida deveria levar ao login com aviso')
      .toHaveURL(/\/login/u, { timeout: 5_000 })

    await logInAnotherTab(page, store.email)
    await confirm(page)
    await soldOnce(store)
  },
)

test(
  'WhatsApp: "pode" depois de a proposta vencer não grava',
  cell({ journey: 'buddy', condition: 'sessao-vencida' }),
  async ({ page, whatsApp }) => {
    const store = await storeWithCoffee(page)
    await writeOnWhatsApp(whatsApp, store, `vende 2 ${COFFEE} no pix`)
    await expireProposal(store)
    const { replies } = await writeOnWhatsApp(whatsApp, store, 'pode')
    expect(replies).toHaveLength(1)
    await nothingSold(store)
    expect(await decisionsOf(store)).toEqual(['expired'])
  },
)

/* -------------------------------------------------------------------------- */
/* Duas abas                                                                  */
/* -------------------------------------------------------------------------- */

/** Uma proposta de cafe na primeira aba e, depois, uma de caneca na segunda. */
async function proposeInTwoTabs(page: Page): Promise<{ store: Store; other: Page }> {
  const store = await storeWithCoffee(page)
  await produtoNovo(page.request, { description: MUG, salePriceCents: 4000, stock: 10 })
  await openAssistant(page)
  await proposeSale(page, 2)
  const other = await page.context().newPage()
  await openAssistant(other)
  await proposeSale(other, 1, MUG)
  return { store, other }
}

test(
  'site: o Confirmar da proposta antiga não grava a da outra aba',
  cell({ journey: 'buddy', condition: 'duas-abas' }),
  async ({ page }) => {
    const { store } = await proposeInTwoTabs(page)
    await nothingSold(store)
    await confirm(page)
    await nothingSold(store)
  },
)

test(
  'site: na mesma tela, a proposta nova tira os botões da antiga',
  cell({ journey: 'buddy', condition: 'duas-abas' }),
  async ({ page }) => {
    const store = await storeWithCoffee(page)
    await produtoNovo(page.request, { description: MUG, salePriceCents: 4000, stock: 10 })
    await openAssistant(page)
    await proposeSale(page, 2)
    await proposeSale(page, 1, MUG)

    /* So a ultima proposta tem botoes, e e ela que vai para o caixa. */
    await expect(confirmButtons(page)).toHaveCount(1)
    await nothingSold(store)
    await confirm(page)
    expect(await soldBy(store.cnpj)).toEqual([{ product: MUG, quantity: 1, gross: 4000 }])
  },
)

test(
  'site: aceitar nas duas abas ao mesmo tempo vende uma vez',
  cell({ journey: 'buddy', condition: 'duas-abas' }),
  async ({ page }) => {
    const store = await storeWithCoffee(page)
    await openAssistant(page)
    const other = await page.context().newPage()
    await openAssistant(other)
    await proposeSale(page, 2)

    await Promise.all([confirm(page), ask(other, 'sim')])
    await soldOnce(store)
    await expect(declineButtons(page)).toHaveCount(0)
  },
)
