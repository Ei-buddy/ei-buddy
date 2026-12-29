import { randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'
import { referenciaDaCobranca } from '../../packages/core/src/receivables/referencia-da-cobranca'
import { createCustomerChargeRepository } from '../../packages/db/src/customer-charge-repository'
import { clienteNovo, lojaNova } from '../../e2e/apoio'
import { expect } from '../campaign'
import { openDatabase, query } from '../database'
import { API_URL, PAYMENT_NOTICE_TOKEN } from '../servers'

/**
 * O que a jornada de cobranca usa: a loja com quem deve, o WhatsApp de mentira,
 * o aviso de pagamento e o que ficou gravado. Nao e `*.spec.ts` para o
 * Playwright nao rodar como teste.
 */

/* -------------------------------------------------------------------------- */
/* Preparo pela api                                                           */
/* -------------------------------------------------------------------------- */

export type Store = { cnpj: string; email: string; companyId: string }

export async function newStore(page: Page): Promise<Store> {
  const { cnpj } = await lojaNova(page.request)
  const [company] = await query<{ id: string }>(`select id from companies where cnpj = $1`, [cnpj])
  return { cnpj, email: `e2e-${cnpj}@teste.local`, companyId: company!.id }
}

export type Decision = 'autorizou' | 'recusou'

export async function decide(page: Page, customerId: string, decision: Decision): Promise<void> {
  const saved = await page.request.put(`/api/clientes/${customerId}/consentimento-whatsapp`, {
    data: { decision: decision === 'autorizou' ? 'opt_in' : 'opt_out' },
  })
  expect(saved.ok(), await saved.text()).toBe(true)
}

export async function newDebtor(
  page: Page,
  name: string,
  { phone = '41988887777', decision }: { phone?: string; decision?: Decision } = {},
): Promise<string> {
  const { id } = await clienteNovo(page.request, name, phone)
  if (decision !== undefined) await decide(page, id, decision)
  return id
}

export async function newDebt(
  page: Page,
  customerId: string,
  description: string,
  amountCents: number,
): Promise<string> {
  const saved = await page.request.post('/api/contas-a-receber', {
    data: { description, amountCents, dueDate: '2027-03-10', customerId },
  })
  expect(saved.status(), await saved.text()).toBe(201)
  const [row] = await query<{ id: string }>(
    `select id from receivables where customer_id = $1 and description = $2`,
    [customerId, description],
  )
  return row!.id
}

/* -------------------------------------------------------------------------- */
/* A tela de contas a receber                                                 */
/* -------------------------------------------------------------------------- */

export async function openReceivables(page: Page): Promise<void> {
  await page.goto('/app/financeiro/contas-a-receber')
  await expect(page.getByRole('button', { name: 'Novo lançamento' }).first()).toBeVisible()
}

export const titleRow = (page: Page, description: string) =>
  page.getByRole('listitem').filter({ hasText: description })

export const chargeDialog = (page: Page, customer: string) =>
  page.getByRole('dialog', { name: `Cobrar ${customer}` })

export const openWhatsAppButton = (page: Page, customer: string) =>
  chargeDialog(page, customer).getByRole('button', { name: 'Abrir WhatsApp' })

export const settleDialog = (page: Page) => page.getByRole('dialog', { name: 'Baixar recebimento' })

export const confirmSettle = (page: Page) =>
  settleDialog(page).getByRole('button', { name: /^Confirmar R\$|Registrando/u })

export async function startCharge(page: Page, description: string): Promise<void> {
  await titleRow(page, description).getByRole('button', { name: 'Cobrar' }).click()
}

export async function startSettle(page: Page, description: string): Promise<void> {
  await titleRow(page, description).getByRole('button', { name: 'Baixar' }).click()
}

export async function typePartial(page: Page, value: string): Promise<void> {
  await settleDialog(page).getByRole('button', { name: 'Baixa parcial' }).click()
  await settleDialog(page).getByLabel('Valor recebido agora').fill(value)
}

export const settlePath = (receivableId: string) => `/api/contas-a-receber/${receivableId}/baixas`

export const chargePath = (customerId: string) => `/api/clientes/${customerId}/cobrancas`

/* -------------------------------------------------------------------------- */
/* O WhatsApp da loja                                                         */
/* -------------------------------------------------------------------------- */

/**
 * So o site do WhatsApp e falso. Cada endereco pedido e uma conversa que a tela
 * abriu, com o numero e o texto que iriam para o cliente. `wa.me` e o caminho do
 * celular; no computador, a tela lembra que nao ha aplicativo e vai ao Web.
 */
export async function fakeWhatsApp(page: Page, status = 200): Promise<URL[]> {
  const opened: URL[] = []
  await page.context().route(/^https:\/\/(web\.whatsapp\.com|wa\.me)\//u, (route) => {
    opened.push(new URL(route.request().url()))
    return route.fulfill({
      status,
      contentType: 'text/html; charset=utf-8',
      body: status === 200 ? 'conversa' : 'fora do ar',
    })
  })
  await page.addInitScript(() => window.sessionStorage.setItem('nr:whatsapp-caminho', 'web'))
  return opened
}

/** No computador a conversa abre em outra aba; no celular, no lugar da tela. */
export async function closeConversations(page: Page): Promise<void> {
  for (const tab of page.context().pages()) if (tab !== page) await tab.close()
}

/* -------------------------------------------------------------------------- */
/* O link de pagamento                                                        */
/* -------------------------------------------------------------------------- */

/**
 * A cobranca com link, gravada pelo mesmo repositorio que o envio usa. Excecao a
 * "preparo pela api": o link so nasce pelo Buddy, que sem modelo de IA responde
 * 503 na campanha.
 */
export async function seedPaymentLink(
  store: Store,
  customerId: string,
  titles: { receivableId: string; amountCents: number }[],
): Promise<string> {
  const reference = referenciaDaCobranca(store.companyId, `qa-${randomUUID()}`)
  const sql = openDatabase() as unknown as Parameters<typeof createCustomerChargeRepository>[0]
  try {
    const charges = createCustomerChargeRepository(sql)
    await charges.registrar({
      companyId: store.companyId,
      customerId,
      externalReference: reference,
      amountCents: titles.reduce((total, title) => total + title.amountCents, 0),
      titulos: titles,
      createdAt: new Date(),
    })
    await charges.saveLink({
      companyId: store.companyId,
      externalReference: reference,
      providerLinkId: `link_${randomUUID()}`,
      checkoutUrl: 'https://fake.payments.local/pay/qa',
      savedAt: new Date(),
    })
  } finally {
    await sql.end()
  }
  return reference
}

/** O aviso como o provedor manda: nome do evento em caixa alta e valor decimal. */
export async function notifyPayment(
  page: Page,
  {
    reference,
    amountCents,
    eventId = `evt_${randomUUID()}`,
    event = 'PAYMENT_RECEIVED',
    token = PAYMENT_NOTICE_TOKEN,
  }: {
    reference: string
    amountCents: number
    eventId?: string
    event?: string
    token?: string
  },
): Promise<{ status: number; body: Record<string, unknown> }> {
  const sent = await page.request.post(`${process.env.API_URL ?? API_URL}/webhooks/asaas/lojas`, {
    headers: { 'asaas-access-token': token },
    data: {
      id: eventId,
      event,
      dateCreated: new Date().toISOString(),
      payment: { id: 'pay_qa', value: amountCents / 100, externalReference: reference },
    },
  })
  return { status: sent.status(), body: (await sent.json()) as Record<string, unknown> }
}

/**
 * Segura a linha do titulo para os dois pedidos se encontrarem la dentro, sem
 * relogio, e so entao a solta. Um para na linha; o outro para nela tambem ou, se
 * for a mesma tentativa, na chave que o primeiro ja prendeu. Nada e escrito aqui.
 */
export async function sendTogether<T>(
  store: Store,
  receivableId: string,
  send: () => Promise<T>,
): Promise<T> {
  type Tx = (parts: TemplateStringsArray, ...values: string[]) => Promise<unknown[]>
  type Lockable = {
    begin: (work: (tx: Tx) => Promise<void>) => Promise<void>
    end: () => Promise<void>
  }
  const sql = openDatabase() as unknown as Lockable
  let sent: Promise<T> | undefined
  try {
    await sql.begin(async (tx) => {
      await tx`select set_config('app.company_id', ${store.companyId}, true)`
      const locked = await tx`select id from receivables where id = ${receivableId} for update`
      expect(locked, 'o titulo tem de estar travado antes de os pedidos sairem').toHaveLength(1)
      sent = send()
      await expect
        .poll(waitingForLock, { message: 'os dois pedidos chegarem a gravacao', timeout: 20_000 })
        .toBe(2)
    })
  } finally {
    await sql.end()
  }
  return sent!
}

async function waitingForLock(): Promise<number> {
  const [row] = await query<{ total: number }>(
    `select count(*)::int as total from pg_locks l join pg_stat_activity a on a.pid = l.pid
      where not l.granted and a.datname = current_database()`,
  )
  return row!.total
}

/* -------------------------------------------------------------------------- */
/* O que ficou gravado                                                        */
/* -------------------------------------------------------------------------- */

export const titlesOf = (cnpj: string) =>
  query<{
    description: string
    amount: number
    settled: number
    status: string
    chargedBy: string | null
  }>(
    `select r.description, r.amount_cents::int as amount,
            r.settled_amount_cents::int as settled, r.status,
            r.last_charge_channel as "chargedBy"
       from receivables r join companies c on c.id = r.company_id
      where c.cnpj = $1 order by r.description`,
    [cnpj],
  )

/** O dinheiro dado como recebido: uma linha por baixa. */
export const settlementsOf = (cnpj: string) =>
  query<{ description: string; amount: number; method: string }>(
    `select r.description, s.amount_cents::int as amount, s.method
       from settlements s join receivables r on r.id = s.receivable_id
       join companies c on c.id = s.company_id
      where c.cnpj = $1 order by r.description, s.amount_cents`,
    [cnpj],
  )

export const paymentLinksOf = (cnpj: string) =>
  query<{ status: string; amount: number }>(
    `select cc.status, cc.amount_cents::int as amount from customer_charges cc
       join companies c on c.id = cc.company_id where c.cnpj = $1`,
    [cnpj],
  )

export const walletBalanceOf = async (customerId: string): Promise<number> => {
  const [row] = await query<{ balance: number }>(
    `select wallet_balance_cents::int as balance from customers where id = $1`,
    [customerId],
  )
  return row!.balance
}
