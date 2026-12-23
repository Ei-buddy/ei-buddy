import type { Page } from '@playwright/test'
import { nextSecond } from '../../apps/api/src/e2e/next-second'
import { startFakeMeta, type FakeMeta } from '../../packages/whatsapp/src/fake-meta/index'
import { aceitarCookies, produtoNovo } from '../../e2e/apoio'
import { expect, test as base } from '../campaign'
import { openDatabase, query } from '../database'
import { BUDDY_URL, FAKE_WHATSAPP } from '../servers'
import { newStore, type Store } from './billing-support'

/**
 * O que a jornada do Buddy usa: o WhatsApp de mentira, o modelo dublê que cai e
 * atrasa, a tela do assistente e o que ficou gravado. Nao e `*.spec.ts` para o
 * Playwright nao rodar como teste.
 *
 * O dublê so entende as frases de `PHRASEBOOK`, em `packages/agent/src/test-support`.
 */

/* -------------------------------------------------------------------------- */
/* O modelo e o WhatsApp                                                      */
/* -------------------------------------------------------------------------- */

type ModelState = 'up' | 'down' | 'down-after-tool' | 'held'

export type Model = {
  become(state: ModelState): Promise<void>
  /** Quantas etapas a falha atingiu: zero e teste que nao derrubou nada. */
  affected(): Promise<number>
}

const MODEL_URL = `${BUDDY_URL}/campanha/modelo`

async function setModel(state: ModelState): Promise<void> {
  const changed = await fetch(MODEL_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ state }),
  }).catch(() => undefined)
  if (changed?.ok) return
  throw new Error(
    'O Buddy da campanha não está no ar. Esta jornada precisa dos servidores dela: rode sem E2E_BASE_URL.',
  )
}

type BuddyFixtures = { model: Model; whatsApp: FakeMeta }

export const test = base.extend<BuddyFixtures>({
  model: [
    // eslint-disable-next-line no-empty-pattern -- o Playwright exige a desestruturacao
    async ({}, use) => {
      await setModel('up')
      await use({
        become: setModel,
        affected: async () => {
          const { affected } = (await (await fetch(MODEL_URL)).json()) as { affected: number }
          return affected
        },
      })
      await setModel('up')
    },
    { auto: true },
  ],
  // eslint-disable-next-line no-empty-pattern -- o Playwright exige a desestruturacao
  whatsApp: async ({}, use) => {
    const fake = await startFakeMeta(FAKE_WHATSAPP)
    await fake.connectWebhook(`${BUDDY_URL}/webhooks/whatsapp`, FAKE_WHATSAPP.verifyToken)
    await use(fake)
    await fake.stop()
  },
})

/* O valor em reais sai com espaco inseparavel. */
const plainSpaces = (text: string): string => text.replaceAll('\u00a0', ' ')

/** O celular da dona, que `lojaNova` deriva do CNPJ. */
export const ownerPhone = ({ cnpj }: Store): string => `55419${cnpj.slice(0, 8)}`

/** Tudo o que ela recebeu do Buddy no WhatsApp, na ordem. */
export const receivedBy = (whatsApp: FakeMeta, store: Store): string[] =>
  whatsApp.sent
    .filter(({ to }) => to === ownerPhone(store))
    .map(({ text }) => plainSpaces(text ?? ''))

/**
 * Escreve como a dona e devolve o que chegou a mais. O webhook so responde no fim
 * do turno. Espera o segundo seguinte: um "pode" no segundo da entrega nao vale.
 */
export async function writeOnWhatsApp(
  whatsApp: FakeMeta,
  store: Store,
  text: string,
): Promise<{ status: number; messageId: string; replies: string[] }> {
  await nextSecond()
  const before = receivedBy(whatsApp, store).length
  const { status, messageId } = await whatsApp.sendText({ from: ownerPhone(store), text })
  return { status, messageId, replies: receivedBy(whatsApp, store).slice(before) }
}

/* -------------------------------------------------------------------------- */
/* A tela do assistente                                                       */
/* -------------------------------------------------------------------------- */

export const COFFEE = 'Cafe Campanha'
export const COFFEE_CENTS = 2500
export const COFFEE_STOCK = 10

export const MESSAGES_PATH = '/api/assistente/mensagens'

export async function storeWithCoffee(page: Page, description = COFFEE): Promise<Store> {
  const store = await newStore(page)
  await produtoNovo(page.request, {
    description,
    salePriceCents: COFFEE_CENTS,
    stock: COFFEE_STOCK,
  })
  return store
}

export async function openAssistant(page: Page): Promise<void> {
  await page.goto('/app/assistente-ia')
  await expect(messageField(page)).toBeVisible()
  await aceitarCookies(page)
}

export const messageField = (page: Page) => page.getByLabel('Mensagem', { exact: true })

export const sendButton = (page: Page) => page.getByRole('button', { name: 'Enviar', exact: true })

const conversation = (page: Page) => page.getByRole('log', { name: 'Conversa com o assistente' })

export const bubbles = (page: Page) => conversation(page).getByRole('listitem')

export const thinking = (page: Page) => conversation(page).getByText('digitando', { exact: true })

export const confirmButtons = (page: Page) =>
  conversation(page).getByRole('button', { name: 'Confirmar' })

export const declineButtons = (page: Page) =>
  conversation(page).getByRole('button', { name: 'Agora não' })

/** Espera o Buddy terminar e devolve o ultimo balao. */
export async function lastReply(page: Page, bubblesBefore: number): Promise<string> {
  await expect.poll(() => bubbles(page).count()).toBeGreaterThanOrEqual(bubblesBefore + 2)
  await expect(thinking(page)).toHaveCount(0)
  return plainSpaces(await bubbles(page).last().innerText())
}

export async function ask(page: Page, text: string): Promise<string> {
  const before = await bubbles(page).count()
  await messageField(page).fill(text)
  await sendButton(page).click()
  return lastReply(page, before)
}

/** Toca no Confirmar da proposta aberta: so ela tem botoes. */
export async function confirm(page: Page): Promise<string> {
  const before = await bubbles(page).count()
  await confirmButtons(page).click()
  return lastReply(page, before)
}

/** Propoe uma venda e espera os botoes. */
export async function proposeSale(page: Page, quantity: number, product = COFFEE): Promise<string> {
  const proposal = await ask(page, `vende ${quantity} ${product} no pix`)
  await expect(bubbles(page).last().getByRole('button', { name: 'Confirmar' })).toBeVisible()
  await expect(confirmButtons(page)).toHaveCount(1)
  return proposal
}

/* -------------------------------------------------------------------------- */
/* O que ficou gravado                                                        */
/* -------------------------------------------------------------------------- */

/** Cada proposta e o que se decidiu dela, na ordem. `null` = aberta. */
export const proposalsOf = (cnpj: string) =>
  query<{ channel: string; action: string; decision: string | null }>(
    `select v.channel, f.action, f.decision from confirmations f
       join conversations v on v.id = f.conversation_id
       join companies c on c.id = f.company_id
      where c.cnpj = $1 order by f.expires_at, f.resolved_at nulls last`,
    [cnpj],
  )

/** As vendas gravadas, pelo que saiu do estoque e entrou no caixa. */
export const soldBy = (cnpj: string) =>
  query<{ product: string; quantity: number; gross: number }>(
    `select i.description as product, i.quantity, s.gross_amount_cents::int as gross
       from sales s join sale_items i on i.sale_id = s.id
       join companies c on c.id = s.company_id
      where c.cnpj = $1 order by s.number`,
    [cnpj],
  )

/** A mensagem ja entrou na caixa, mesmo que o turno anterior ainda a segure. */
export const hasArrived = async (messageId: string): Promise<boolean> => {
  const events = await query(
    `select 1 from webhook_events where provider = 'meta' and event_id = $1`,
    [messageId],
  )
  return events.length > 0
}

/** O tempo passa: a proposta aberta venceu ha um minuto. A espera de verdade e de 5. */
export async function expireProposal({ companyId }: Store): Promise<void> {
  const sql = openDatabase()
  try {
    const expired = await sql.unsafe(
      `update confirmations set expires_at = now() - interval '1 minute'
        where company_id = $1 and resolved_at is null returning id`,
      [companyId],
    )
    expect(expired, 'tem de haver uma proposta aberta para vencer').toHaveLength(1)
  } finally {
    await sql.end()
  }
}
