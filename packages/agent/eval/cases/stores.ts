import type { PayableOutput, ReceivableOutput } from '@na-regua/contracts'
import type { AgentUseCases } from '../../src/catalog.js'
import {
  cliente,
  criarLojaDeTeste,
  produto,
  type LojaDeTeste,
} from '../../src/test-support/loja-de-teste.js'

/** A loja de teste nasce sem contas nem vendas. Aqui ela ganha as que cada caso precisa. */

export function withAnswers(store: LojaDeTeste, answers: Partial<AgentUseCases>): LojaDeTeste {
  return { ...store, useCases: { ...store.useCases, ...answers } }
}

const DUE_THIS_WEEK = '2026-10-09'

type OpenPayable = Pick<PayableOutput, 'id' | 'supplier' | 'description' | 'amountCents'>
type OpenReceivable = Pick<
  ReceivableOutput,
  'id' | 'customerId' | 'customerName' | 'description' | 'amountCents'
>

export function withOpenPayable(store: LojaDeTeste, payable: OpenPayable): LojaDeTeste {
  const open: PayableOutput = {
    settledAmountCents: 0,
    dueDate: DUE_THIS_WEEK,
    status: 'open',
    attachmentKey: null,
    accountId: null,
    recurrenceId: null,
    occurrenceNumber: null,
    occurrenceCount: null,
    createdAt: '2026-10-01T12:00:00.000Z',
    ...payable,
  }
  const totalCents = open.amountCents
  return withAnswers(store, {
    listPayables: async () => ({
      grupos: [{ faixa: 'week', payables: [open], count: 1, totalCents }],
      totalCents,
      temVencidas: false,
      quitadas: [],
    }),
  })
}

export function withOpenReceivables(
  store: LojaDeTeste,
  ...receivables: readonly OpenReceivable[]
): LojaDeTeste {
  const open = receivables.map((receivable): ReceivableOutput => ({
    saleId: null,
    netAmountCents: receivable.amountCents,
    settledAmountCents: 0,
    dueDate: DUE_THIS_WEEK,
    installmentNumber: 1,
    installmentCount: 1,
    status: 'open',
    createdAt: '2026-10-01T12:00:00.000Z',
    lastChargedAt: null,
    lastChargeChannel: null,
    ...receivable,
  }))
  const totalCents = sum(open.map((r) => r.amountCents))
  return withAnswers(store, {
    listReceivables: async () => ({
      grupos: [{ faixa: 'week', receivables: open, count: open.length, totalCents }],
      totalCents,
      temVencidas: false,
      quitadas: [],
    }),
  })
}

type PastSale = {
  readonly on: string
  readonly customerId: 'cli-maria' | 'cli-joao' | 'cli-joana'
  readonly productId: 'p-cafe' | 'p-acucar'
  readonly quantity: number
}

const PRODUCTS = {
  'p-cafe': { description: 'café em grãos', salePriceCents: 2_500, costPriceCents: 1_000 },
  'p-acucar': { description: 'açúcar', salePriceCents: 600, costPriceCents: 400 },
} as const

const CUSTOMERS = { 'cli-maria': 'Maria', 'cli-joao': 'João', 'cli-joana': 'Joana' } as const

/** Hoje, na loja de teste, é terça, 2026-10-06. */
const PAST_SALES: readonly PastSale[] = [
  { on: '2026-10-06', customerId: 'cli-maria', productId: 'p-cafe', quantity: 2 },
  { on: '2026-10-06', customerId: 'cli-joana', productId: 'p-acucar', quantity: 3 },
  { on: '2026-10-05', customerId: 'cli-maria', productId: 'p-cafe', quantity: 1 },
  { on: '2026-10-02', customerId: 'cli-joao', productId: 'p-cafe', quantity: 4 },
  { on: '2026-09-20', customerId: 'cli-maria', productId: 'p-cafe', quantity: 10 },
  { on: '2026-09-10', customerId: 'cli-joana', productId: 'p-acucar', quantity: 10 },
]

const EXPENSES = [{ on: '2026-10-03', amountCents: 5_000 }] as const

/**
 * Uma loja com movimento: as respostas dependem do período e do cliente pedidos,
 * então o número só sai certo se o Buddy consultar o que a dona perguntou.
 *
 * Hoje 68,00; ontem 25,00; domingo nada; outubro 193,00 (resultado 61,00);
 * setembro 310,00.
 */
export function storeWithSales(): LojaDeTeste {
  const store = criarLojaDeTeste({
    clientes: [
      cliente(),
      cliente({ id: 'cli-joao', name: 'João', walletBalanceCents: 8_730 }),
      cliente({ id: 'cli-joana', name: 'Joana' }),
    ],
    produtos: [
      produto({ id: 'p-cafe', stock: 14, ...PRODUCTS['p-cafe'] }),
      produto({ id: 'p-acucar', stock: 30, ...PRODUCTS['p-acucar'] }),
    ],
  })
  return withAnswers(store, {
    listSales: async (_ctx, input) => {
      const sales = salesIn(input).filter(
        (s) => input.customerId === undefined || s.customerId === input.customerId,
      )
      const revenueCents = sum(sales.map(revenueOf))
      return {
        sales: [],
        total: sales.length,
        page: 1,
        pageSize: 20,
        summary: {
          salesCount: sales.length,
          grossCents: revenueCents,
          netCents: revenueCents,
          cardFeeCents: 0,
          discountCents: 0,
          taxCents: 0,
          netAfterFeesCents: revenueCents,
          averageTicketCents: sales.length === 0 ? null : Math.round(revenueCents / sales.length),
        },
      }
    },
    revenueByMonth: async (_ctx, { from, to }) => {
      const sales = salesIn({ from, to })
      const months = [...new Set(sales.map((s) => s.on.slice(0, 7)))].toSorted().map((month) => {
        const own = sales.filter((s) => s.on.startsWith(month))
        const netCents = sum(own.map(revenueOf))
        return {
          month,
          grossCents: netCents,
          discountsCents: 0,
          netCents,
          salesCount: own.length,
          averageTicketCents: Math.round(netCents / own.length),
        }
      })
      return { from, to, months, totalNetCents: sum(months.map((m) => m.netCents)) }
    },
    buildDre: async (ctx, period) => {
      const sales = salesIn(period)
      const netRevenueCents = sum(sales.map(revenueOf))
      const costCents = sum(sales.map((s) => PRODUCTS[s.productId].costPriceCents * s.quantity))
      const expensesCents = sum(
        EXPENSES.filter((e) => isWithin(e.on, period)).map((e) => e.amountCents),
      )
      return {
        /* Só os campos que o Buddy lê mudam; os outros ficam como na loja padrão. */
        ...(await store.useCases.buildDre(ctx, period)),
        netRevenueCents,
        costCents,
        expensesCents,
        resultCents: netRevenueCents - costCents - expensesCents,
      }
    },
    rankCustomers: async (_ctx, { from, to }) => {
      const sales = salesIn({ from, to })
      const customers = [...new Set(sales.map((s) => s.customerId))].map((customerId) => {
        const own = sales.filter((s) => s.customerId === customerId)
        return {
          customerId,
          customerName: CUSTOMERS[customerId],
          netCents: sum(own.map(revenueOf)),
          salesCount: own.length,
          lastSaleOn:
            own
              .map((s) => s.on)
              .toSorted()
              .at(-1) ?? to,
        }
      })
      return {
        from,
        to,
        customers: customers.toSorted((a, b) => b.netCents - a.netCents),
        unidentifiedCents: 0,
      }
    },
    rankProducts: async (_ctx, { from, to }) => {
      const sales = salesIn({ from, to })
      const products = [...new Set(sales.map((s) => s.productId))].map((productId) => {
        const own = sales.filter((s) => s.productId === productId)
        return {
          productId,
          productName: PRODUCTS[productId].description,
          quantity: sum(own.map((s) => s.quantity)),
          netCents: sum(own.map(revenueOf)),
        }
      })
      return {
        from,
        to,
        products: products.toSorted((a, b) => b.netCents - a.netCents),
        unlinkedCents: 0,
      }
    },
  })
}

type Period = { readonly from?: string | undefined; readonly to?: string | undefined }

function salesIn(period: Period): readonly PastSale[] {
  return PAST_SALES.filter((s) => isWithin(s.on, period))
}

function isWithin(day: string, { from, to }: Period): boolean {
  return (from === undefined || day >= from) && (to === undefined || day <= to)
}

function revenueOf(sale: PastSale): number {
  return PRODUCTS[sale.productId].salePriceCents * sale.quantity
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0)
}
