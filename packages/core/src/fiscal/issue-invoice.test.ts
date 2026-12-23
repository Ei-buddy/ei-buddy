import {
  ErroDeIntegracao,
  type InvoiceConsultation,
  type InvoiceIssueResult,
  type IssueInvoiceRequest,
} from '@na-regua/contracts'
import { beforeEach, describe, expect, it } from 'vitest'
import { AppError } from '../app-error.js'
import type { VendaParaNota } from '../ports/sale-fiscal.js'
import { InMemoryUsage } from '../usage/fakes.js'
import { InMemoryInvoices } from './fakes.js'
import { issueInvoiceJob, resumePendingInvoices } from './issue-invoice.js'

/**
 * Enviar a nota pedida sem perder e sem dobrar — TRI-038, TRI-039.
 *
 * O provedor daqui conta o que RECEBEU. As corridas com o estorno se provam no
 * Postgres, em `packages/db`.
 */

const COMPANY = 'empresa-1'
const MINUTE = 60_000

const authorized = (issuedAt: string): InvoiceIssueResult => ({
  status: 'authorized',
  accessKey: '4'.repeat(44),
  number: 1,
  series: 1,
  danfeUrl: 'https://nota.invalid/1',
  xml: '<nfeProc/>',
  issuedAt,
})

const REFUSED: InvoiceIssueResult = {
  status: 'rejected',
  rejection: { code: '462', message: 'CSC invalido.' },
}

const SALE: VendaParaNota = {
  saleId: 'venda-1',
  returnedAmountCents: 0,
  items: [
    {
      productId: 'p-1',
      description: 'Cafe',
      quantity: 1,
      returnedQuantity: 0,
      unitPriceCents: 1990,
      unitOfMeasure: 'un',
      ncm: '09011110',
      cfop: '5102',
      taxSituationCode: '102',
    },
  ],
  payments: [{ method: 'cash', amountCents: 1990 }],
  recipient: undefined,
}

const down = () =>
  new ErroDeIntegracao('Focus NFe não respondeu.', { provedor: 'focusnfe', operacao: 'nota' })

let clock: Date
let store: InMemoryInvoices
let usage: InMemoryUsage
let sent: IssueInvoiceRequest[]
let onSend: (r: IssueInvoiceRequest) => InvoiceIssueResult
let known: () => InvoiceConsultation | undefined

const wait = (ms: number) => (clock = new Date(clock.getTime() + ms))

const deps = () => ({
  requests: store,
  invoices: {
    issue: async (r: IssueInvoiceRequest) => {
      sent.push(r)
      const { companyId, saleId } = r
      return (await store.save({ companyId, saleId, resultado: onSend(r) })).resultado
    },
    consult: async () => known(),
  },
  now: () => clock,
  usage,
})

async function requested(saleId = 'venda-1') {
  await store.open(COMPANY, saleId, { requestedAt: clock, requestedBy: 'usuario-1' })
  const requestedAt = clock.toISOString()
  const request = { companyId: COMPANY, saleId, requestedAt } as IssueInvoiceRequest
  return (build: () => Promise<IssueInvoiceRequest> = async () => request) =>
    issueInvoiceJob(
      deps(),
      { companyId: COMPANY, saleId, requestedAt, requestedBy: 'usuario-1' },
      build,
    )
}

const situation = () => store.situationOf(COMPANY, 'venda-1')

beforeEach(() => {
  clock = new Date('2026-09-04T12:00:00.000Z')
  store = new InMemoryInvoices(() => clock)
  usage = new InMemoryUsage()
  sent = []
  onSend = (r) => authorized(r.sentAt!)
  known = () => undefined
})

/** Um envio cuja resposta nunca chegou. */
async function lostReply() {
  const run = await requested()
  onSend = () => {
    throw down()
  }
  await expect(run()).rejects.toThrow('não respondeu')
  onSend = (r) => authorized(r.sentAt!)
  return run
}

describe('enviar a nota pedida', () => {
  it('leva a hora do ENVIO, e nao a do pedido que esperou na fila', async () => {
    const run = await requested()
    wait(3 * 60 * MINUTE)
    expect(await run()).toMatchObject({ status: 'authorized', issuedAt: clock.toISOString() })
    expect(await situation()).toEqual({ status: 'authorized' })
  })

  it('repetir um job ja resolvido nao envia de novo', async () => {
    const run = await requested()
    await run()
    expect(await run()).toEqual({ status: 'nothing-to-do' })
    expect(sent).toHaveLength(1)
  })

  it('resposta perdida: a nota achada vale, com a hora em que saiu, e conta uma vez', async () => {
    const run = await lostReply()
    const sentAt = clock.toISOString()
    wait(MINUTE)
    known = () => authorized(clock.toISOString())

    expect(await run()).toMatchObject({ status: 'authorized', issuedAt: sentAt })
    expect(sent).toHaveLength(1)
    expect(await usage.names()).toEqual(['invoice_authorized'])
  })

  it('o provedor nao a conhece, ou recusou a versao antiga: envia', async () => {
    const run = await lostReply()
    known = () => REFUSED
    expect(await run()).toMatchObject({ status: 'authorized' })
    expect(sent).toHaveLength(2)
  })

  it('ainda processando no provedor: nao envia, e a fila pergunta de novo', async () => {
    const run = await lostReply()
    known = () => ({ status: 'processing' })
    await expect(run()).rejects.toThrow(/ainda está processando/)
    expect(sent).toHaveLength(1)
    expect((await situation())?.status).toBe('processing')
  })

  it('cancelada direto no emissor: termina com esse motivo, e nunca envia outra', async () => {
    const run = await lostReply()
    known = () => ({ status: 'cancelled' })
    expect(await run()).toMatchObject({ rejection: { code: 'LOCAL-CANCELADA-NO-EMISSOR' } })
    expect(sent).toHaveLength(1)
  })

  it('retirada pelo estorno: so consulta, e so termina quando ja da para saber', async () => {
    const run = await lostReply()
    await store.withdraw(COMPANY, 'venda-1')

    expect(await run()).toEqual({ status: 'awaiting-provider' })
    expect((await situation())?.status).toBe('processing')

    wait(3 * MINUTE)
    expect(await run()).toMatchObject({ rejection: { code: 'LOCAL-NAO-ENVIADA' } })
    expect(sent).toHaveLength(1)
  })

  it('a venda que nao pode mais virar nota termina com o motivo, sem enviar', async () => {
    const run = await requested()
    const outcome = await run(async () => {
      throw AppError.validation('Produto sem NCM.')
    })
    expect(outcome).toMatchObject({ rejection: { message: 'Produto sem NCM.' } })
    expect(sent).toEqual([])
  })
})

describe('retomar as paradas — TRI-039', () => {
  const resume = () =>
    resumePendingInvoices(
      { ...deps(), sales: { forInvoice: async (_c, saleId) => ({ ...SALE, saleId }) } },
      COMPANY,
    )

  it('pedido que a fila perdeu sai sozinho, montado da venda', async () => {
    await requested()
    expect(await resume()).toEqual({ resolved: 0, stillPending: 0, authorizedAfterReversal: [] })

    wait(3 * MINUTE)
    expect(await resume()).toMatchObject({ resolved: 1, stillPending: 0 })
    expect(sent).toMatchObject([{ saleId: 'venda-1', items: [{ ncm: '09011110' }] }])
  })

  it('provedor fora: para na primeira, e a proxima volta comeca por outra', async () => {
    await requested('venda-1')
    wait(1000)
    await requested('venda-2')
    wait(3 * MINUTE)
    onSend = () => {
      throw down()
    }
    expect(await resume()).toMatchObject({ resolved: 0, stillPending: 2 })
    expect(sent.map((r) => r.saleId)).toEqual(['venda-1'])

    await resume()
    expect(sent.map((r) => r.saleId)).toEqual(['venda-1', 'venda-2'])
  })
})
