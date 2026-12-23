import type { PayableOutput, ReceivableOutput } from '@na-regua/contracts'
import type { LojaDeTeste } from '../../src/test-support/loja-de-teste.js'

/** A loja de teste nasce sem contas. Aqui ela ganha um título aberto que vence esta semana. */

const DUE_THIS_WEEK = '2026-10-09'

export function withOpenPayable(
  store: LojaDeTeste,
  payable: Pick<PayableOutput, 'id' | 'supplier' | 'description' | 'amountCents'>,
): LojaDeTeste {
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
  return {
    ...store,
    useCases: {
      ...store.useCases,
      listPayables: async () => ({
        grupos: [{ faixa: 'week', payables: [open], count: 1, totalCents }],
        totalCents,
        temVencidas: false,
        quitadas: [],
      }),
    },
  }
}

export function withOpenReceivable(
  store: LojaDeTeste,
  receivable: Pick<
    ReceivableOutput,
    'id' | 'customerId' | 'customerName' | 'description' | 'amountCents'
  >,
): LojaDeTeste {
  const open: ReceivableOutput = {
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
  }
  const totalCents = open.amountCents
  return {
    ...store,
    useCases: {
      ...store.useCases,
      listReceivables: async () => ({
        grupos: [{ faixa: 'week', receivables: [open], count: 1, totalCents }],
        totalCents,
        temVencidas: false,
        quitadas: [],
      }),
    },
  }
}
