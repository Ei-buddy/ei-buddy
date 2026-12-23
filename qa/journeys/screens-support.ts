import { randomUUID } from 'node:crypto'
import { clienteNovo, lojaNova, produtoNovo } from '../../e2e/apoio'
import type { Page } from '@playwright/test'
import { expect, type KnownError } from '../campaign'
import { openDatabase } from '../database'
import { visitorOf } from '../routes'
import { HIDDEN_MENU } from './sales-support'

/**
 * Como chegar a cada tela fora das jornadas — NR-428. Tela sem parametro no
 * endereco nao precisa de nada aqui: entra sozinha. Com `[id]`, so a receita sabe
 * qual dado criar; sem ela a tela aparece no relatorio como sem verificacao.
 */

/* -------------------------------------------------------------------------- */
/* A loja com alguma coisa dentro                                             */
/* -------------------------------------------------------------------------- */

const OWNER_NAME = 'Dona E2E'
const CUSTOMER_NAME = 'Maria Aparecida dos Santos Oliveira'
const PRODUCT_NAME = 'Balcão refrigerado vertical de duas portas'
const TICKET_SUBJECT = 'Dúvida sobre o fechamento do caixa'
/* Valor alto: loja zerada so tem numero curto, que cabe em qualquer lugar. */
const PRICE_CENTS = 1_234_567
const DAYS_AHEAD = 30

export type Store = {
  userId: string
  customerId: string
  productId: string
  saleId: string
  quoteId: string
}

const inDays = (days: number): string =>
  new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)

async function created<Body>(
  page: Page,
  path: string,
  data: object,
  headers: Record<string, string> = {},
): Promise<Body> {
  const response = await page.request.post(path, { data, headers })
  expect(response.ok(), `${path} ${response.status()}: ${await response.text()}`).toBe(true)
  return (await response.json()) as Body
}

/** Cliente, produto, venda, orcamento, conta a receber e chamado, tudo pela api. */
export async function openStore(page: Page): Promise<Store> {
  await lojaNova(page.request)
  const profile = await page.request.get('/api/perfil')
  const { userId } = (await profile.json()) as { userId: string }
  const { id: customerId } = await clienteNovo(page.request, CUSTOMER_NAME)
  const { id: productId } = await produtoNovo(page.request, {
    description: PRODUCT_NAME,
    salePriceCents: PRICE_CENTS,
    stock: 10,
  })
  const item = { productId, quantity: 2, unitPriceCents: PRICE_CENTS }
  const { sale } = await created<{ sale: { id: string } }>(
    page,
    '/api/vendas',
    { items: [item], payments: [{ method: 'pix', amountCents: 2 * PRICE_CENTS }], customerId },
    { 'idempotency-key': randomUUID() },
  )
  const quote = await created<{ id: string }>(page, '/api/orcamentos', {
    customerId,
    items: [item],
    validUntil: inDays(DAYS_AHEAD),
  })
  await created(page, '/api/contas-a-receber', {
    description: 'Parcela combinada no balcão',
    amountCents: PRICE_CENTS,
    dueDate: inDays(DAYS_AHEAD),
    customerId,
  })
  await created(page, '/api/suporte/chamados', {
    subject: TICKET_SUBJECT,
    category: 'outro',
    body: 'Queria entender como conferir o dinheiro no fim do dia.',
  })
  return { userId, customerId, productId, saleId: sale.id, quoteId: quote.id }
}

/* -------------------------------------------------------------------------- */
/* Super Admin                                                                */
/* -------------------------------------------------------------------------- */

async function writeDatabase(statement: string, userId: string): Promise<void> {
  const client = openDatabase()
  try {
    await client.unsafe(statement, [userId])
  } finally {
    await client.end()
  }
}

/* A api so deixa um Super Admin criar outro: o primeiro e direto no banco, como
   no `pnpm db:super-admin`. */
export const grantSuperAdmin = (userId: string): Promise<void> =>
  writeDatabase('insert into platform_admins (user_id, granted_by) values ($1, $1)', userId)

/* Sobrando um no banco de quem roda, o `pnpm db:super-admin` passaria a recusar. */
export const revokeSuperAdmin = (userId: string): Promise<void> =>
  writeDatabase('delete from platform_admins where user_id = $1', userId)

/* -------------------------------------------------------------------------- */
/* Receitas                                                                   */
/* -------------------------------------------------------------------------- */

export type Target = {
  path: string
  /** Texto que prova que abriu o dado preparado, e nao uma tela vazia. */
  shows?: string
  /** O mesmo, quando o dado aparece dentro de um campo. */
  filled?: string
}

export type Recipe = {
  target?: (store: Store | undefined) => Target
  /** Endereco em que a tela termina, quando redireciona. */
  arrivesAt?: string
  isNotFound?: boolean
}

const withStore = (target: (store: Store) => Target): Recipe => ({
  target: (store) => {
    if (store === undefined) throw new Error('A receita pede uma loja, e a rota é pública.')
    return target(store)
  },
})

const notFound = (path: string, shows: string): Recipe => ({
  target: () => ({ path, shows }),
  isNotFound: true,
})

const RECIPES: Record<string, Recipe> = {
  '/not-found': notFound('/endereco-que-nao-existe', 'Este endereço não existe ou mudou de lugar.'),
  '/app/[...resto]': notFound('/app/endereco-que-nao-existe', 'Não encontramos o que você procura'),
  '/app/financeiro': { arrivesAt: '/app/financeiro/contas-a-receber' },
  '/app/clientes/[id]': withStore((s) => ({
    path: `/app/clientes/${s.customerId}`,
    shows: CUSTOMER_NAME,
  })),
  '/app/clientes/[id]/editar': withStore((s) => ({
    path: `/app/clientes/${s.customerId}/editar`,
    filled: CUSTOMER_NAME,
  })),
  '/app/produtos/[id]': withStore((s) => ({
    path: `/app/produtos/${s.productId}`,
    shows: PRODUCT_NAME,
  })),
  '/app/produtos/[id]/editar': withStore((s) => ({
    path: `/app/produtos/${s.productId}/editar`,
    filled: PRODUCT_NAME,
  })),
  '/app/vendas/[id]': withStore((s) => ({
    path: `/app/vendas/${s.saleId}`,
    shows: PRODUCT_NAME,
  })),
  '/app/vendas/[id]/comprovante': withStore((s) => ({
    path: `/app/vendas/${s.saleId}/comprovante`,
    shows: PRODUCT_NAME,
  })),
  '/app/orcamentos/[id]': withStore((s) => ({
    path: `/app/orcamentos/${s.quoteId}`,
    shows: CUSTOMER_NAME,
  })),
  '/app/auditoria/[actorId]': withStore((s) => ({
    path: `/app/auditoria/${s.userId}`,
    shows: OWNER_NAME,
  })),
  '/app/plataforma/auditoria/[actorId]': withStore((s) => ({
    path: `/app/plataforma/auditoria/${s.userId}`,
    shows: OWNER_NAME,
  })),
}

/** `undefined`: ninguem sabe abrir esta tela ainda. */
export function recipeFor(route: string): Recipe | undefined {
  const recipe = RECIPES[route]
  if (recipe !== undefined) return recipe
  return route.includes('[') ? undefined : {}
}

/* -------------------------------------------------------------------------- */
/* Erros ja registrados                                                       */
/* -------------------------------------------------------------------------- */

const UNMARKED_SEARCH: KnownError = {
  triage: 'TRI-072',
  error: 'input "Buscar fornecedor" · não mostra que está com o foco',
}

/** O que ja esta na triagem, por tela. O menu fechado do celular e de todo o painel. */
export function knownErrorsOf(route: string): KnownError[] {
  if (visitorOf(route) === 'visitor') return []
  return route === '/app/cadastros/fornecedores' ? [HIDDEN_MENU, UNMARKED_SEARCH] : [HIDDEN_MENU]
}
