import type { IssueInvoiceRequest, ServiceInvoiceRequest } from '@na-regua/contracts'
import {
  issueServiceInvoiceJob,
  requestInvoice,
  requestServiceInvoice,
  resumePendingInvoices,
} from '@na-regua/core'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createInvoiceStore } from './invoice-repository.js'
import { createSaleFiscalReader } from './sale-fiscal-repository.js'
import { createServiceInvoiceRepository } from './service-invoice-repository.js'
import {
  isService,
  type Line,
  openTestStore,
  pay,
  type Return,
  type TestStore,
} from './test-store.js'

/**
 * A nota de venda devolvida em parte — TRI-094, NR-426.
 *
 * Venda, devolucao e pedido passam pelos casos de uso de verdade, sobre o Postgres:
 * o que se prova e que a nota soma o que a loja ficou depois de devolver, e so o banco
 * sabe quanto foi. O provedor daqui guarda o que recebeu.
 */

const DATABASE_URL = process.env.DATABASE_URL
const MIGRATION_URL = process.env.DATABASE_MIGRATION_URL ?? DATABASE_URL

const grossOf = (items: readonly { unitPriceCents: number; quantity: number }[]) =>
  items.reduce((sum, i) => sum + i.unitPriceCents * i.quantity, 0)

const nfceTotal = ({ items }: IssueInvoiceRequest) =>
  grossOf(items) - items.reduce((sum, i) => sum + (i.discountCents ?? 0), 0)

const paidIn = ({ payments }: IssueInvoiceRequest) =>
  payments.reduce((sum, p) => sum + p.amountCents, 0)

const nfseTotal = ({ service }: ServiceInvoiceRequest) =>
  service.amountCents - (service.discountCents ?? 0)

const quantities = ({ items }: IssueInvoiceRequest) =>
  items.map((i) => [i.description, i.quantity]).sort()

describe.skipIf(!DATABASE_URL)('nota de venda devolvida em parte — TRI-094', () => {
  let store: TestStore
  let queued: IssueInvoiceRequest[]
  let queuedServices: ServiceInvoiceRequest[]
  let sentServices: ServiceInvoiceRequest[]

  const invoices = () => createInvoiceStore(store.sql, 'homologacao')
  const services = () => createServiceInvoiceRepository(store.sql, 'homologacao')

  /* ------------------------------- acoes ------------------------------- */

  const ask = async (saleId: string): Promise<IssueInvoiceRequest> => {
    await requestInvoice(
      {
        sales: createSaleFiscalReader(store.sql),
        store: invoices(),
        queue: { enqueue: async (r) => (queued.push(r), true) },
      },
      store.context(),
      { saleId },
    )
    return queued.at(-1)!
  }

  const askService = async (saleId: string): Promise<ServiceInvoiceRequest> => {
    await requestServiceInvoice(
      {
        nfse: services(),
        queue: { enqueueIssue: async (r) => void queuedServices.push(r) },
        cities: { codigoIbge: async () => '4106902' },
      },
      store.context(),
      { saleId },
    )
    return queuedServices.at(-1)!
  }

  const sendService = (request: ServiceInvoiceRequest) =>
    issueServiceInvoiceJob(
      {
        nfse: services(),
        issuer: {
          issue: async (r) => (sentServices.push(r), { status: 'processing' }),
          consult: async () => undefined,
        },
        queue: { enqueueCheck: async () => undefined },
        now: () => new Date(),
      },
      request,
    )

  /** A retomada do worker, sobre o que ficou pendente. */
  const sweep = async (): Promise<IssueInvoiceRequest[]> => {
    await store.inTenant(
      (tx) => tx`UPDATE invoices SET updated_at = updated_at - interval '3 minutes'`,
    )
    const sent: IssueInvoiceRequest[] = []
    await resumePendingInvoices(
      {
        requests: invoices(),
        sales: createSaleFiscalReader(store.sql),
        invoices: {
          issue: async (r) => {
            sent.push(r)
            return { status: 'rejected', rejection: { code: '1', message: 'teste' } }
          },
          consult: async () => undefined,
        },
        now: () => new Date(),
      },
      store.companyId,
    )
    return sent
  }

  beforeAll(async () => {
    store = await openTestStore(DATABASE_URL!, MIGRATION_URL!, '5')
  }, 60_000)

  beforeEach(async () => {
    await store.inTenant((tx) => tx`DELETE FROM invoices WHERE status = 'processing'`)
    queued = []
    queuedServices = []
    sentServices = []
  })

  afterAll(() => store?.close())

  it('leva so a quantidade que ficou, e item todo devolvido nao aparece', async () => {
    const { saleId, charged } = await store.sell([
      ['coffee', 3, 1_990],
      ['cookie', 2, 500],
    ])
    const { refundCents } = await store.giveBack(saleId, [
      ['coffee', 1],
      ['cookie', 2],
    ])
    const nota = await ask(saleId)

    expect(quantities(nota)).toEqual([['coffee', 2]])
    expect(nfceTotal(nota)).toBe(3_980)
    expect(nfceTotal(nota)).toBe(charged - refundCents)
    expect(nota.payments).toEqual([{ method: 'cash', amountCents: 3_980 }])
  })

  describe('a conta fecha no centavo: cobrado menos devolvido', () => {
    const cases: readonly {
      readonly name: string
      readonly lines: readonly Line[]
      readonly discount: number
      readonly returns: readonly Return[]
      readonly payments?: Parameters<TestStore['sell']>[2]
    }[] = [
      {
        name: 'com desconto na venda',
        lines: [['coffee', 3, 1_000]],
        discount: 301,
        returns: [[['coffee', 1]]],
      },
      {
        name: 'devolvida em duas vezes',
        lines: [
          ['coffee', 7, 1_433],
          ['cookie', 3, 99],
        ],
        discount: 457,
        returns: [
          [['coffee', 2]],
          [
            ['coffee', 3],
            ['cookie', 1],
          ],
        ],
      },
      {
        name: 'o mesmo produto em duas linhas de precos diferentes',
        lines: [
          ['coffee', 2, 1_990],
          ['coffee', 2, 1_490],
        ],
        discount: 77,
        returns: [[['coffee', 3]]],
      },
      {
        name: 'paga em duas formas',
        lines: [['coffee', 3, 1_111]],
        discount: 0,
        returns: [[['coffee', 1]]],
        payments: [pay('pix', 1_000), pay('cash', 2_333)],
      },
      {
        name: 'no meio centavo',
        lines: [['coffee', 2, 500]],
        discount: 1,
        returns: [[['coffee', 1]]],
      },
      {
        name: 'mercadoria e servico, com desconto',
        lines: [
          ['coffee', 3, 1_277],
          ['haircut', 2, 4_501],
        ],
        discount: 1_003,
        returns: [
          [
            ['coffee', 1],
            ['haircut', 1],
          ],
        ],
      },
    ]

    it.each(cases)('$name', async ({ lines, discount, returns, payments }) => {
      const { saleId, charged } = await store.sell(lines, discount, payments)
      let returned = 0
      for (const items of returns) {
        returned += (await store.giveBack(saleId, items)).refundCents
      }

      const nfce = await ask(saleId)
      const nfse = lines.some(([product]) => isService(product))
        ? nfseTotal(await askService(saleId))
        : 0
      expect(nfceTotal(nfce) + nfse).toBe(charged - returned)
      expect(paidIn(nfce)).toBe(nfceTotal(nfce))
    })
  })

  it('a NFS-e leva so os servicos que ficaram, e a tela mostra o mesmo valor', async () => {
    const { saleId } = await store.sell([
      ['haircut', 2, 5_000],
      ['shave', 1, 3_000],
    ])
    await store.giveBack(saleId, [
      ['haircut', 1],
      ['shave', 1],
    ])
    const { service } = await askService(saleId)

    expect(service).toMatchObject({ amountCents: 5_000, description: '1x haircut' })
    expect(await services().find(store.companyId, saleId)).toMatchObject({
      amountCents: 5_000,
      description: '1x haircut',
    })
  })

  it('sobrou so servico: nao sai NFC-e; sobrou so mercadoria: nao sai NFS-e', async () => {
    const mixed: readonly Line[] = [
      ['coffee', 1, 1_990],
      ['haircut', 1, 5_000],
    ]
    const onlyService = (await store.sell(mixed)).saleId
    await store.giveBack(onlyService, [['coffee', 1]])
    await expect(ask(onlyService)).rejects.toThrow(/mercadoria.*devolvida.*NFS-e/)
    expect(nfseTotal(await askService(onlyService))).toBe(5_000)

    const onlyGoods = (await store.sell(mixed)).saleId
    await store.giveBack(onlyGoods, [['haircut', 1]])
    await expect(askService(onlyGoods)).rejects.toThrow(/serviços.*devolvidos.*NFC-e/)
    expect(nfceTotal(await ask(onlyGoods))).toBe(1_990)
  })

  it('pedida, devolvida em parte e pedida de novo: a retomada envia o valor certo', async () => {
    const { saleId } = await store.sell([['coffee', 3, 1_990]])
    await ask(saleId)
    await store.giveBack(saleId, [['coffee', 1]])
    await ask(saleId)

    const [sent] = await sweep()
    expect(quantities(sent!)).toEqual([['coffee', 2]])
    expect(nfceTotal(sent!)).toBe(3_980)
    expect(paidIn(sent!)).toBe(3_980)
  })

  it('job de NFS-e com o conteudo antigo: envia e grava o que ficou', async () => {
    const { saleId } = await store.sell([['haircut', 2, 5_000]], 1_000)
    /* A devolucao entrou entre a leitura da venda e a gravacao do pedido. */
    const stale = {
      ...(await askService(saleId)),
      requestedAt: new Date(Date.now() + 1_000).toISOString(),
    }
    await store.giveBack(saleId, [['haircut', 1]])
    const { amountCents, discountCents = 0, description } = stale.service
    const requestedAt = new Date(stale.requestedAt)
    await services().open(store.companyId, saleId, {
      amountCents,
      discountCents,
      description,
      requestedAt,
    })

    await sendService(stale)
    expect(sentServices[0]!.service).toMatchObject({
      amountCents: 5_000,
      discountCents: 500,
      description: '1x haircut',
    })
    expect(await services().find(store.companyId, saleId)).toMatchObject({
      amountCents: 5_000,
      discountCents: 500,
      description: '1x haircut',
    })
  })
})
