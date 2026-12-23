import { randomUUID } from 'node:crypto'
import {
  type ErroDeIntegracao as IntegrationError,
  ErroDeIntegracao,
  type InvoiceConsultation,
  type InvoiceIssueResult,
  type IssueInvoiceRequest,
  type ServiceInvoiceRequest,
  type ServiceInvoiceResult,
} from '@na-regua/contracts'
import {
  cancelSale,
  type ExecutionContext,
  issueInvoiceJob,
  issueServiceInvoiceJob,
  type PendingInvoiceDeps,
  requestInvoice,
  requestServiceInvoice,
  resumePendingInvoices,
  returnSaleItems,
} from '@na-regua/core'
import postgres, { type Sql } from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createInvoiceStore } from './invoice-repository.js'
import { listCompaniesWithPendingInvoices } from './list-company-ids.js'
import { migrate } from './migrate.js'
import {
  createSaleCancellationUnitOfWork,
  createSaleReturnUnitOfWork,
} from './sale-cancellation.js'
import { createSaleFiscalReader } from './sale-fiscal-repository.js'
import { createServiceInvoiceRepository } from './service-invoice-repository.js'
import { withTenant } from './tenant.js'
import { cnpjDeTeste, conectarComoAplicacao, type ConexaoDeAplicacao } from './test-support.js'

/**
 * Nenhuma nota autorizada para venda estornada — TRI-038, NR-426.
 *
 * O que so o banco prova: o pedido, o envio e o estorno AO MESMO TEMPO, cada um na
 * sua conexao, nas duas ordens. A SEFAZ daqui e um registro do que ela recebeu: a
 * pergunta de todo teste e se sobrou documento de uma venda desfeita.
 */

const DATABASE_URL = process.env.DATABASE_URL
const MIGRATION_URL = process.env.DATABASE_MIGRATION_URL ?? DATABASE_URL
const APPLICATION = `invoice-races-${process.pid}`

type Failure = 'lost-reply' | 'down' | undefined

/** O provedor: guarda o que recebeu, e sabe perder a resposta e ficar fora do ar. */
function createSefaz() {
  const received: string[] = []
  const documents = new Map<string, string>()
  let failure: Failure
  let whileSending: (() => Promise<unknown>) | undefined

  const down = (): IntegrationError =>
    new ErroDeIntegracao('Focus NFe não respondeu.', { provedor: 'focusnfe', operacao: 'nota' })

  return {
    received,
    documents,
    fail: (next: Failure) => (failure = next),
    whileSending: (work: () => Promise<unknown>) => (whileSending = work),

    /** Uma referencia da uma nota so, como na Focus. */
    async send(saleId: string, sentAt: string): Promise<void> {
      if (failure === 'down') throw down()
      received.push(saleId)
      documents.set(saleId, documents.get(saleId) ?? sentAt)
      const interrupt = whileSending
      whileSending = undefined
      await interrupt?.()
      if (failure === 'lost-reply') throw down()
    },
    find(saleId: string): string | undefined {
      if (failure === 'down') throw down()
      return documents.get(saleId)
    },
  }
}

const accessKeyOf = (saleId: string) =>
  BigInt(`0x${saleId.replaceAll('-', '')}`)
    .toString()
    .padStart(44, '0')
    .slice(-44)

const nfceOf = (saleId: string, issuedAt: string): InvoiceIssueResult => ({
  status: 'authorized',
  accessKey: accessKeyOf(saleId),
  number: 1,
  series: 1,
  danfeUrl: 'https://nota.invalid/1',
  xml: '<nfeProc/>',
  issuedAt,
})

const nfseOf = (saleId: string, issuedAt: string): ServiceInvoiceResult => ({
  status: 'authorized',
  number: '1',
  accessKey: accessKeyOf(saleId).padStart(50, '0'),
  danfseUrl: 'https://nota.invalid/s.pdf',
  xmlPath: '/s.xml',
  issuedAt,
})

describe.skipIf(!DATABASE_URL)('nota a caminho e estorno ao mesmo tempo — TRI-038', () => {
  let admin: Sql
  let sql: Sql
  let application: ConexaoDeAplicacao
  let companyId: string
  let userId: string
  let productId: string
  let serviceId: string
  let sefaz: ReturnType<typeof createSefaz>
  let queued: IssueInvoiceRequest[]
  let queuedServices: ServiceInvoiceRequest[]

  const context = (over: Partial<ExecutionContext> = {}): ExecutionContext => ({
    companyId,
    userId,
    role: 'owner',
    channel: 'app',
    requestId: 'req-teste',
    now: new Date(),
    ...over,
  })

  const inTenant = <T>(work: Parameters<typeof withTenant<T>>[2]) =>
    withTenant(sql, companyId, work)

  /* ------------------------------ as pecas ------------------------------ */

  const store = () => createInvoiceStore(sql, 'homologacao')
  const services = () => createServiceInvoiceRepository(sql, 'homologacao')

  const issuer = {
    async issue(request: IssueInvoiceRequest): Promise<InvoiceIssueResult> {
      const sentAt = request.sentAt ?? request.requestedAt
      await sefaz.send(request.saleId, sentAt)
      const saved = await store().save({
        companyId: request.companyId,
        saleId: request.saleId,
        resultado: nfceOf(request.saleId, sentAt),
      })
      return saved.resultado
    },
    async consult({ saleId }: { saleId: string }): Promise<InvoiceConsultation | undefined> {
      const issuedAt = sefaz.find(saleId)
      return issuedAt === undefined ? undefined : nfceOf(saleId, issuedAt)
    },
  }

  const serviceIssuer = {
    async issue({ saleId, requestedAt }: ServiceInvoiceRequest): Promise<ServiceInvoiceResult> {
      await sefaz.send(saleId, requestedAt)
      return nfseOf(saleId, requestedAt)
    },
    async consult({ saleId }: { saleId: string }): Promise<ServiceInvoiceResult | undefined> {
      const issuedAt = sefaz.find(saleId)
      return issuedAt === undefined ? undefined : nfseOf(saleId, issuedAt)
    },
  }

  const pendingInvoices = (): PendingInvoiceDeps => ({
    nfce: { requests: store(), issuer },
    nfse: { requests: services(), issuer: serviceIssuer },
  })

  /* ------------------------------- acoes ------------------------------- */

  const ask = (saleId: string) =>
    requestInvoice(
      {
        sales: createSaleFiscalReader(sql),
        store: store(),
        queue: { enqueue: async (r) => (queued.push(r), true) },
      },
      context(),
      { saleId },
    )

  const jobDeps = () => ({ requests: store(), invoices: issuer, now: () => new Date() })

  const send = (request: IssueInvoiceRequest, beforeSending?: () => Promise<unknown>) =>
    issueInvoiceJob(
      jobDeps(),
      {
        companyId,
        saleId: request.saleId,
        requestedAt: request.requestedAt,
        requestedBy: request.requestedBy ?? null,
      },
      async () => {
        await beforeSending?.()
        return request
      },
    )

  const sweep = () =>
    resumePendingInvoices({ ...jobDeps(), sales: createSaleFiscalReader(sql) }, companyId)

  const cancel = (saleId: string) =>
    cancelSale(
      {
        uow: createSaleCancellationUnitOfWork(sql, 'homologacao'),
        pendingInvoices: pendingInvoices(),
      },
      context(),
      { saleId, reason: 'cliente desistiu' },
    )

  const giveBack = (saleId: string, product = productId) =>
    returnSaleItems(
      {
        returns: createSaleReturnUnitOfWork(sql, 'homologacao'),
        pendingInvoices: pendingInvoices(),
      },
      context(),
      { saleId, reason: 'defeito', items: [{ productId: product, quantity: 1 }] },
    )

  const askService = (saleId: string) =>
    requestServiceInvoice(
      {
        nfse: services(),
        queue: { enqueueIssue: async (r) => void queuedServices.push(r) },
        cities: { codigoIbge: async () => '4106902' },
      },
      context(),
      { saleId },
    )

  const sendService = (request: ServiceInvoiceRequest) =>
    issueServiceInvoiceJob(
      {
        nfse: services(),
        issuer: serviceIssuer,
        queue: { enqueueCheck: async () => undefined },
        now: () => new Date(),
      },
      request,
    )

  /* ------------------------------ o gravado ------------------------------ */

  async function newSale(product = productId): Promise<string> {
    const id = randomUUID()
    await inTenant(async (tx) => {
      const [counter] = await tx<{ next_counter: string }[]>`SELECT next_counter('sale')`
      await tx`
        INSERT INTO sales (id, company_id, number, status, gross_amount_cents, net_amount_cents)
        VALUES (${id}, ${companyId}, ${counter!.next_counter}, 'settled', 1990, 1990)
      `
      await tx`
        INSERT INTO sale_items (company_id, sale_id, product_id, description, unit_of_measure,
                                quantity, unit_price_cents, total_cents)
        VALUES (${companyId}, ${id}, ${product}, 'Cafe', 'un', 1, 1990, 1990)
      `
      await tx`
        INSERT INTO payments (company_id, sale_id, method, amount_cents)
        VALUES (${companyId}, ${id}, 'cash', 1990)
      `
    })
    return id
  }

  const saleStatus = async (saleId: string): Promise<string> => {
    const [row] = await inTenant(
      (tx) => tx<{ status: string }[]>`SELECT status FROM sales WHERE id = ${saleId}`,
    )
    return row!.status
  }

  const invoiceStatus = async (saleId: string) =>
    (await store().situationOf(companyId, saleId))?.status

  /** O invariante: venda desfeita nao tem documento na SEFAZ. */
  async function expectNoInvoiceOfReversedSale(saleId: string): Promise<void> {
    const isReversed = ['cancelled', 'returned'].includes(await saleStatus(saleId))
    expect({ isReversed, hasDocument: sefaz.documents.has(saleId) }).not.toEqual({
      isReversed: true,
      hasDocument: true,
    })
  }

  /** O ultimo envio passa a ter sido ha `minutes`. */
  const ageLastSend = (saleId: string, minutes: number) =>
    inTenant(
      (tx) => tx`
        UPDATE invoices
           SET last_sent_at = last_sent_at - ${minutes} * interval '1 minute',
               updated_at = updated_at - ${minutes} * interval '1 minute'
         WHERE sale_id = ${saleId}
      `,
    )

  /* ------------------------------ encontro ------------------------------ */

  const waiting = async (): Promise<number> => {
    const [row] = await admin<{ total: number }[]>`
      SELECT count(DISTINCT l.pid)::int AS total
        FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
       WHERE NOT l.granted AND a.application_name = ${APPLICATION}
    `
    return row!.total
  }

  /**
   * Prende a venda, poe um na fila da trava, depois o outro, e solta: o Postgres
   * atende na ordem de chegada. Os dois estao dentro do banco ao mesmo tempo, e a
   * ordem nao depende de sorte.
   */
  async function inOrder(
    saleId: string,
    first: () => Promise<unknown>,
    then: () => Promise<unknown>,
  ) {
    let outcome: Promise<PromiseSettledResult<unknown>[]> | undefined
    await admin.begin(async (tx) => {
      await tx`SELECT id FROM sales WHERE id = ${saleId} FOR UPDATE`
      const one = first()
      one.catch(() => undefined)
      await expect.poll(waiting, { timeout: 10_000, interval: 10 }).toBe(1)
      const other = then()
      outcome = Promise.allSettled([one, other])
      await expect.poll(waiting, { timeout: 10_000, interval: 10 }).toBe(2)
    })
    return (await outcome!).map((r) => r.status)
  }

  beforeAll(async () => {
    await migrate(MIGRATION_URL!)
    admin = postgres(DATABASE_URL!, { max: 4, onnotice: () => {} })
    application = await conectarComoAplicacao(admin, DATABASE_URL!, {
      max: 8,
      connection: { application_name: APPLICATION },
    })
    sql = application.sql

    companyId = randomUUID()
    userId = randomUUID()
    productId = randomUUID()
    serviceId = randomUUID()
    const cnpj = cnpjDeTeste('4')
    await admin`
      INSERT INTO users (id, name, email) VALUES (${userId}, 'Ana', ${`ana@${cnpj}.local`})
    `
    await inTenant(async (tx) => {
      await tx`
        INSERT INTO companies (id, legal_name, cnpj, email, phone, city, state,
                               national_service_code)
        VALUES (${companyId}, 'Loja da Corrida', ${cnpj}, ${`c@${cnpj}.local`}, '41999990000',
                'Curitiba', 'PR', '060101')
      `
      await tx`
        INSERT INTO products (id, company_id, description, internal_code, unit_of_measure,
                              sale_price_cents, stock, ncm, cfop, tax_situation_code, nbs_code)
        VALUES (${productId}, ${companyId}, 'Cafe', 'CAFE', 'un', 1990, 1000, '09012100', '5102',
                '102', NULL),
               (${serviceId}, ${companyId}, 'Corte', 'CORTE', 'un', 1990, 1000, NULL, NULL, NULL,
                '101011000')
      `
    })
  }, 60_000)

  beforeEach(async () => {
    /* A varredura olha a loja inteira: o que um teste deixou pendente nao conta no outro. */
    await inTenant((tx) => tx`DELETE FROM invoices WHERE status = 'processing'`)
    sefaz = createSefaz()
    queued = []
    queuedServices = []
  })

  afterAll(async () => {
    await application?.encerrar()
    await admin?.end({ timeout: 5 })
  })

  describe('pedido e estorno no mesmo instante', () => {
    it('o pedido chega primeiro: o estorno o retira, e o worker nao envia nada', async () => {
      const saleId = await newSale()
      const outcome = await inOrder(
        saleId,
        () => ask(saleId),
        () => cancel(saleId),
      )

      expect(outcome).toEqual(['fulfilled', 'fulfilled'])
      expect(await saleStatus(saleId)).toBe('cancelled')
      expect(await store().situationOf(companyId, saleId)).toMatchObject({
        status: 'rejected',
        rejection: { code: 'LOCAL-NAO-ENVIADA' },
      })

      /* O job que ja estava na fila acorda depois. */
      expect(await send(queued[0]!)).toEqual({ status: 'nothing-to-do' })
      expect(sefaz.received).toEqual([])
    })

    it('o estorno chega primeiro: o pedido e recusado, e nem entra na fila', async () => {
      const saleId = await newSale()
      const outcome = await inOrder(
        saleId,
        () => cancel(saleId),
        () => ask(saleId),
      )

      expect(outcome).toEqual(['fulfilled', 'rejected'])
      expect(await saleStatus(saleId)).toBe('cancelled')
      expect(await invoiceStatus(saleId)).toBeUndefined()
      expect(queued).toEqual([])
    })

    it('a devolucao inteira segue a mesma regra, nas duas ordens', async () => {
      const [asked, returned] = [await newSale(), await newSale()]
      expect(
        await inOrder(
          asked,
          () => ask(asked),
          () => giveBack(asked),
        ),
      ).toEqual(['fulfilled', 'fulfilled'])
      expect(await send(queued[0]!)).toEqual({ status: 'nothing-to-do' })

      expect(
        await inOrder(
          returned,
          () => giveBack(returned),
          () => ask(returned),
        ),
      ).toEqual(['fulfilled', 'rejected'])
      expect(sefaz.received).toEqual([])
    })
  })

  describe('envio e estorno no mesmo instante', () => {
    it('o envio chega primeiro: ou o estorno e recusado, ou nada foi emitido', async () => {
      const saleId = await newSale()
      await ask(saleId)
      await inOrder(
        saleId,
        () => send(queued[0]!),
        () => cancel(saleId),
      )
      await expectNoInvoiceOfReversedSale(saleId)
    })

    it('o estorno chega primeiro: o envio nao sai', async () => {
      const saleId = await newSale()
      await ask(saleId)
      await inOrder(
        saleId,
        () => cancel(saleId),
        () => send(queued[0]!),
      )
      expect(await saleStatus(saleId)).toBe('cancelled')
      expect(sefaz.received).toEqual([])
    })

    /* O buraco que conferir a venda no worker deixaria aberto. */
    it('estorno DEPOIS de o worker conferir a venda e ANTES do envio: nada sai', async () => {
      const saleId = await newSale()
      await ask(saleId)

      expect(await send(queued[0]!, () => cancel(saleId))).toEqual({ status: 'nothing-to-do' })
      expect(await saleStatus(saleId)).toBe('cancelled')
      expect(sefaz.received).toEqual([])
    })

    it('estorno com a nota ja na SEFAZ e a resposta a caminho: recusado', async () => {
      const saleId = await newSale()
      await ask(saleId)
      let refusal: unknown
      sefaz.whileSending(async () => {
        refusal = await cancel(saleId).catch((e: unknown) => e)
      })

      expect(await send(queued[0]!)).toMatchObject({ status: 'authorized' })
      expect(refusal).toMatchObject({ code: 'CONFLICT' })
      expect(await saleStatus(saleId)).toBe('settled')
      expect(await invoiceStatus(saleId)).toBe('authorized')
    })

    it('muitas vendas, tudo junto e sem ordem combinada: o invariante vale sempre', async () => {
      const sales = await Promise.all(Array.from({ length: 24 }, () => newSale()))
      await Promise.all(
        sales.map(async (saleId, i) => {
          const sendIt = () => send(queued.find((q) => q.saleId === saleId)!)
          /* O estorno entra em um de quatro pontos do caminho da nota. */
          const meetings: readonly (() => Promise<unknown>)[] = [
            () => Promise.allSettled([ask(saleId).then(sendIt), cancel(saleId)]),
            () => ask(saleId).then(() => Promise.allSettled([sendIt(), cancel(saleId)])),
            () => ask(saleId).then(() => Promise.allSettled([cancel(saleId), sendIt()])),
            () =>
              ask(saleId)
                .then(sendIt)
                .then(() => cancel(saleId).catch(() => undefined)),
          ]
          await meetings[i % meetings.length]!()
        }),
      )
      for (const saleId of sales) await expectNoInvoiceOfReversedSale(saleId)

      const statuses = await Promise.all(sales.map(saleStatus))
      /* A corrida exercitou os dois lados, ou nao provou nada. */
      expect(new Set(statuses)).toEqual(new Set(['settled', 'cancelled']))
    }, 30_000)
  })

  describe('a resposta do provedor se perdeu', () => {
    const sendAndLose = async (): Promise<string> => {
      const saleId = await newSale()
      await ask(saleId)
      sefaz.fail('lost-reply')
      await expect(send(queued[0]!)).rejects.toThrow('não respondeu')
      sefaz.fail(undefined)
      return saleId
    }

    it('continua "processando", e a tentativa seguinte acha a nota em vez de emitir outra', async () => {
      const saleId = await sendAndLose()
      expect(await invoiceStatus(saleId)).toBe('processing')

      expect(await send(queued[0]!)).toMatchObject({ status: 'authorized' })
      expect(sefaz.received).toHaveLength(1)
    })

    it('o estorno descobre a nota, a guarda e pede para cancela-la', async () => {
      const saleId = await sendAndLose()
      await expect(cancel(saleId)).rejects.toThrow('Esta venda tem nota emitida')
      expect(await saleStatus(saleId)).toBe('settled')
      expect(await invoiceStatus(saleId)).toBe('authorized')
    })

    it('com o provedor fora, o estorno e recusado, diz quando libera, e para os envios', async () => {
      const saleId = await sendAndLose()
      sefaz.fail('down')
      await expect(cancel(saleId)).rejects.toThrow(
        /Paramos os envios dela.*liberado em \d\d\/\d\d/u,
      )
      expect(await saleStatus(saleId)).toBe('settled')
      expect(await store().situationOf(companyId, saleId)).toMatchObject({ isWithdrawn: true })
    })

    it('24 horas sem resposta: o estorno passa, e a nota que aparecer e denunciada', async () => {
      const saleId = await sendAndLose()
      sefaz.fail('down')
      await ageLastSend(saleId, 23 * 60)
      await expect(cancel(saleId)).rejects.toMatchObject({ code: 'CONFLICT' })

      await ageLastSend(saleId, 2 * 60)
      await cancel(saleId)
      expect(await saleStatus(saleId)).toBe('cancelled')

      sefaz.fail(undefined)
      await ageLastSend(saleId, 60)
      expect(await sweep()).toMatchObject({ resolved: 1, authorizedAfterReversal: [saleId] })
      expect(sefaz.received).toHaveLength(1)
    })
  })

  describe('o pedido nao chegou ao provedor', () => {
    const sendToNobody = async (): Promise<string> => {
      const saleId = await newSale()
      await ask(saleId)
      sefaz.fail('down')
      await expect(send(queued[0]!)).rejects.toThrow('não respondeu')
      sefaz.fail(undefined)
      return saleId
    }

    it('logo depois do envio, "nao conheco" ainda nao prova nada: espere 2 minutos', async () => {
      const saleId = await sendToNobody()
      await expect(cancel(saleId)).rejects.toThrow('Espere 2 minutos')
      expect(await saleStatus(saleId)).toBe('settled')

      await ageLastSend(saleId, 3)
      await cancel(saleId)
      expect(await saleStatus(saleId)).toBe('cancelled')
      expect(await send(queued[0]!)).toEqual({ status: 'nothing-to-do' })
      expect(sefaz.received).toEqual([])
    })

    it('a varredura retoma a nota parada, uma vez, com a hora do envio — TRI-039', async () => {
      const saleId = await sendToNobody()
      expect(await sweep()).toMatchObject({ resolved: 0 })

      await ageLastSend(saleId, 3)
      expect(await listCompaniesWithPendingInvoices(sql, 'homologacao')).toContain(companyId)
      expect(await listCompaniesWithPendingInvoices(sql, 'producao')).not.toContain(companyId)
      expect(await sweep()).toMatchObject({ resolved: 1, authorizedAfterReversal: [] })
      expect(sefaz.received).toEqual([saleId])
      expect(Date.parse(sefaz.documents.get(saleId)!)).toBeGreaterThan(
        Date.parse(queued[0]!.requestedAt),
      )
    })
  })

  describe('job que ja estava na fila antes desta guarda', () => {
    const oldJob = (saleId: string): IssueInvoiceRequest => ({
      companyId,
      saleId,
      series: 1,
      items: [],
      payments: [],
      requestedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    })

    it('de venda de pe: ganha o pedido, pergunta antes e emite uma vez', async () => {
      const saleId = await newSale()
      expect(await send(oldJob(saleId))).toMatchObject({ status: 'authorized' })
      expect(sefaz.received).toEqual([saleId])
    })

    it('de venda ja estornada: nao emite', async () => {
      const saleId = await newSale()
      await cancel(saleId)
      expect(await send(oldJob(saleId))).toEqual({ status: 'nothing-to-do' })
      expect(sefaz.received).toEqual([])
    })
  })

  it('dois workers com o mesmo pedido: um envia, o outro espera a vez', async () => {
    const saleId = await newSale()
    await ask(saleId)
    let other: unknown
    const mine = send(queued[0]!, async () => {
      other = await send(queued[0]!).catch((e: unknown) => e)
    })
    expect(await mine).toMatchObject({ status: 'authorized' })
    expect(other).toBeInstanceOf(ErroDeIntegracao)
    expect(sefaz.received).toHaveLength(1)
  })

  describe('NFS-e', () => {
    it('o pedido chega primeiro: o estorno o retira, e o worker nao envia nada', async () => {
      const saleId = await newSale(serviceId)
      expect(
        await inOrder(
          saleId,
          () => askService(saleId),
          () => cancel(saleId),
        ),
      ).toEqual(['fulfilled', 'fulfilled'])
      expect(await saleStatus(saleId)).toBe('cancelled')
      expect(await sendService(queuedServices[0]!)).toBe('nada-a-fazer')
      expect(sefaz.received).toEqual([])
    })

    it('o estorno chega primeiro: o pedido e recusado', async () => {
      const saleId = await newSale(serviceId)
      expect(
        await inOrder(
          saleId,
          () => cancel(saleId),
          () => askService(saleId),
        ),
      ).toEqual(['fulfilled', 'rejected'])
      expect(queuedServices).toEqual([])
    })

    it('estorno com a nota ja no emissor: recusado, e a nota fica com a loja', async () => {
      const saleId = await newSale(serviceId)
      await askService(saleId)
      let refusal: unknown
      sefaz.whileSending(async () => {
        refusal = await giveBack(saleId, serviceId).catch((e: unknown) => e)
      })
      await sendService(queuedServices[0]!)
      expect(refusal).toMatchObject({ code: 'CONFLICT' })
      expect(await saleStatus(saleId)).toBe('settled')
      expect((await services().find(companyId, saleId))?.status).toBe('authorized')
    })

    it('muitas vendas, tudo junto: o invariante vale sempre', async () => {
      const sales = await Promise.all(Array.from({ length: 16 }, () => newSale(serviceId)))
      await Promise.all(
        sales.map(async (saleId, i) => {
          const requested = askService(saleId).then(() =>
            sendService(queuedServices.find((q) => q.saleId === saleId)!),
          )
          const pause = new Promise((resolve) => setTimeout(resolve, (i % 8) * 50))
          await Promise.allSettled([requested, pause.then(() => cancel(saleId))])
        }),
      )
      for (const saleId of sales) await expectNoInvoiceOfReversedSale(saleId)
    }, 30_000)
  })
})
