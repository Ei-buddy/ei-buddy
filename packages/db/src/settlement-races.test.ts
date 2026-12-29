import { randomUUID } from 'node:crypto'
import type { SettleReceivableInput } from '@na-regua/contracts'
import {
  cancelPayable,
  cancelReceivable,
  cancelSale,
  confirmReconciliations,
  type ExecutionContext,
  referenciaDaCobranca,
  registerSale,
  returnSaleItems,
  reverseSettlement,
  settleCustomerCharge,
  settlePayable,
  settleReceivable,
  undoReconciliation,
  updateReceivable,
} from '@na-regua/core'
import postgres, { type Sql } from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  createBankTransactionWriter,
  createConciliacaoComBaixaUnitOfWork,
  createReconciliationQueries,
  createReconciliationUnitOfWork,
} from './bank-transaction-repository.js'
import { createCustomerChargeRepository } from './customer-charge-repository.js'
import { migrate } from './migrate.js'
import { createPayableUnitOfWork } from './payable-repository.js'
import { createManualReceivableUnitOfWork } from './receivable-repository.js'
import {
  createSaleCancellationUnitOfWork,
  createSaleReturnUnitOfWork,
} from './sale-cancellation.js'
import { createSaleUnitOfWork } from './sale-unit-of-work.js'
import { createSettlementUnitOfWork } from './settlement-repository.js'
import {
  cnpjDeTeste,
  conectarComoAplicacao,
  type ConexaoDeAplicacao,
  withoutInvoices,
} from './test-support.js'
import { withTenant } from './tenant.js'

/**
 * O mesmo pagamento entra uma vez so — TRI-034 e TRI-035.
 *
 * O que so o banco prova: pedidos AO MESMO TEMPO, cada um na sua conexao. A linha
 * do titulo fica presa ate todos chegarem nela (`meetAt`), para o encontro nao
 * depender de sorte. Depois de cada teste, tres contas tem de fechar: o baixado de
 * cada titulo e a soma das baixas dele, titulo cancelado nao tem dinheiro, e o
 * fiado do cliente e o que ele ainda deve.
 */

const DATABASE_URL = process.env.DATABASE_URL
const MIGRATION_URL = process.env.DATABASE_MIGRATION_URL ?? DATABASE_URL

const PARALLEL = 6
const APPLICATION = `settlement-races-${process.pid}`
const TODAY = '2026-12-23'

type TitleTable = 'receivables' | 'payables'

describe.skipIf(!DATABASE_URL)('o mesmo pagamento entra uma vez so', () => {
  let admin: Sql
  let sql: Sql
  let application: ConexaoDeAplicacao
  let companyId: string
  let userId: string
  let customerId: string
  let coffee: string

  const context = (over: Partial<ExecutionContext> = {}): ExecutionContext => ({
    companyId,
    userId,
    role: 'owner',
    channel: 'app',
    requestId: 'req-teste',
    now: new Date('2026-12-23T13:00:00.000Z'),
    ...over,
  })

  const inTenant = <T>(work: Parameters<typeof withTenant<T>>[2]) =>
    withTenant(sql, companyId, work)

  /* ------------------------------ preparo ------------------------------ */

  async function newCustomer(balanceCents = 0): Promise<string> {
    const id = randomUUID()
    await inTenant(
      (tx) => tx`
        INSERT INTO customers (id, company_id, name, wallet_balance_cents, wallet_limit_cents)
        VALUES (${id}, ${companyId}, 'Joana', ${balanceCents}, 10000000)
      `,
    )
    return id
  }

  /** Um titulo de fiado, com o saldo do cliente ja somado. */
  async function debt(amountCents: number, customer = customerId): Promise<string> {
    const id = randomUUID()
    await inTenant(async (tx) => {
      await tx`
        INSERT INTO receivables (id, company_id, customer_id, origin, description, amount_cents,
                                 net_amount_cents, due_date, is_customer_debt)
        VALUES (${id}, ${companyId}, ${customer}, 'manual', 'Fiado de dezembro', ${amountCents},
                ${amountCents}, ${TODAY}, true)
      `
      await tx`
        UPDATE customers SET wallet_balance_cents = wallet_balance_cents + ${amountCents}
         WHERE id = ${customer}
      `
    })
    return id
  }

  async function bill(amountCents: number): Promise<string> {
    const id = randomUUID()
    await inTenant(
      (tx) => tx`
        INSERT INTO payables (id, company_id, supplier, description, amount_cents, due_date)
        VALUES (${id}, ${companyId}, 'Copel', 'Energia', ${amountCents}, ${TODAY})
      `,
    )
    return id
  }

  async function paymentLink(titles: { receivableId: string; amountCents: number }[]) {
    const reference = referenciaDaCobranca(companyId, randomUUID())
    await createCustomerChargeRepository(sql).registrar({
      companyId,
      customerId,
      externalReference: reference,
      amountCents: titles.reduce((total, t) => total + t.amountCents, 0),
      titulos: titles,
      createdAt: new Date(),
    })
    return reference
  }

  /** Uma venda de tres cafes no fiado: R$ 30,00, um titulo so. */
  async function walletSale() {
    const { sale } = await registerSale(
      {
        unitOfWork: createSaleUnitOfWork(sql),
        settings: {
          forSale: async () => ({
            taxRules: { regime: 'simples_nacional', defaultRate: 6 },
            cardFees: { rates: [], settlementDays: 30 },
            discountPolicy: { maxDiscountRate: 100 },
          }),
        },
      },
      context(),
      {
        customerId,
        items: [{ productId: coffee, quantity: 3, unitPriceCents: 1000 }],
        payments: [{ method: 'wallet', amountCents: 3000 }],
      },
    )
    const [title] = await inTenant(
      (tx) => tx<{ id: string }[]>`SELECT id FROM receivables WHERE sale_id = ${sale.id}`,
    )
    return { saleId: sale.id, titleId: title!.id }
  }

  /** Linhas do extrato, na ordem dada, uma por titulo. */
  async function statement(
    lines: { direction: 'credit' | 'debit'; amountCents: number }[],
  ): Promise<string[]> {
    const batch = randomUUID()
    await createBankTransactionWriter(sql).insertIgnoringDuplicates(
      lines.map((line, i) => ({
        companyId,
        externalId: `${batch}-${i}`,
        ...line,
        postedOn: TODAY,
        description: `linha ${i}`,
        counterparty: null,
        importedBy: userId,
        importedAt: new Date(),
      })),
    )
    const rows = await inTenant(
      (tx) => tx<{ id: string }[]>`
        SELECT id FROM bank_transactions WHERE external_id LIKE ${`${batch}-%`}
         ORDER BY statement_position
      `,
    )
    return rows.map((r) => r.id)
  }

  /* ------------------------------- acoes ------------------------------- */

  const uow = () => ({ uow: createSettlementUnitOfWork(sql) })

  const receive = (
    receivableId: string,
    amountCents: number,
    { key, ...over }: Partial<SettleReceivableInput> & { key?: string } = {},
  ) =>
    settleReceivable(uow(), context(key === undefined ? {} : { idempotencyKey: key }), {
      receivableId,
      amountCents,
      method: 'pix',
      settledOn: TODAY,
      ...over,
    })

  const pay = (payableId: string, amountCents: number, key?: string) =>
    settlePayable(uow(), context(key === undefined ? {} : { idempotencyKey: key }), {
      payableId,
      amountCents,
      settledOn: TODAY,
      bankAccount: 'Dinheiro do caixa',
    })

  const reverse = (settlementId: string) =>
    reverseSettlement(uow(), context(), { settlementId, reason: 'baixa errada' })

  const notify = (
    externalReference: string,
    amountCents: number,
    eventId: string,
    settlements = uow(),
  ) =>
    settleCustomerCharge(
      { ...settlements, charges: createCustomerChargeRepository(sql) },
      {
        eventId,
        type: 'payment.authorized',
        chargeId: 'pay_1',
        externalReference,
        amountCents,
        occurredAt: new Date().toISOString(),
      },
      companyId,
      new Date('2026-12-23T13:00:00.000Z'),
    )

  const reconciliation = () => ({
    uow: createReconciliationUnitOfWork(sql),
    queries: createReconciliationQueries(sql),
    baixas: createConciliacaoComBaixaUnitOfWork(sql),
  })

  const confirm = (pairs: { transactionId: string; entryId: string }[]) =>
    confirmReconciliations(reconciliation(), context(), {
      bankAccount: 'Dinheiro do caixa',
      pairs: pairs.map((p) => ({ ...p, entryKind: 'receivable' as const })),
    })

  const cancel = (saleId: string) =>
    cancelSale(
      {
        uow: createSaleCancellationUnitOfWork(sql, 'homologacao'),
        pendingInvoices: withoutInvoices(sql),
      },
      context(),
      {
        saleId,
        reason: 'cliente desistiu',
      },
    )

  const giveBack = (saleId: string, quantity: number) =>
    returnSaleItems(
      {
        returns: createSaleReturnUnitOfWork(sql, 'homologacao'),
        pendingInvoices: withoutInvoices(sql),
      },
      context(),
      {
        saleId,
        reason: 'defeito',
        items: [{ productId: coffee, quantity }],
      },
    )

  /* ------------------------------ encontro ------------------------------ */

  /** Dispara tudo junto e separa o que entrou do que foi recusado. */
  async function race(attempts: Promise<unknown>[]) {
    const results = await Promise.allSettled(attempts)
    return {
      done: results.filter((r) => r.status === 'fulfilled').length,
      refused: results.flatMap((r) => (r.status === 'rejected' ? [r.reason as unknown] : [])),
    }
  }

  const waiting = async (): Promise<number> => {
    const [row] = await admin<{ total: number }[]>`
      SELECT count(DISTINCT l.pid)::int AS total
        FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
       WHERE NOT l.granted AND a.application_name = ${APPLICATION}
    `
    return row!.total
  }

  /** Prende a linha do titulo ate todos os pedidos chegarem nela, e solta. */
  async function meetAt(table: TitleTable, id: string, start: (() => Promise<unknown>)[]) {
    let outcome: ReturnType<typeof race> | undefined
    await admin.begin(async (tx) => {
      await tx`SELECT id FROM ${tx(table)} WHERE id = ${id} FOR UPDATE`
      outcome = race(start.map((run) => run()))
      await expect.poll(waiting, { timeout: 10_000, interval: 20 }).toBe(start.length)
    })
    return outcome!
  }

  const times = (count: number, run: () => Promise<unknown>) =>
    Array.from({ length: count }, () => run)

  /** Recusa do sistema, com explicacao: nem erro de banco, nem impasse entre travas. */
  const expectRefusals = (refused: unknown[], count: number) => {
    for (const error of refused) {
      expect(error).toMatchObject({
        code: expect.stringMatching(/^(CONFLICT|VALIDATION_FAILED)$/u),
      })
    }
    expect(refused).toHaveLength(count)
  }

  /* ------------------------------ o gravado ------------------------------ */

  const chargeStatus = async (reference: string) =>
    (await createCustomerChargeRepository(sql).porReferencia(companyId, reference))?.status

  const amounts = async (titleId: string): Promise<number[]> => {
    const rows = await inTenant(
      (tx) => tx<{ amount: string }[]>`
        SELECT amount_cents AS amount FROM settlements
         WHERE receivable_id = ${titleId} OR payable_id = ${titleId}
         ORDER BY created_at, amount_cents DESC
      `,
    )
    return rows.map((r) => Number(r.amount))
  }

  const walletOf = async (id = customerId): Promise<number> => {
    const [row] = await inTenant(
      (tx) => tx<{ balance: string }[]>`
        SELECT wallet_balance_cents AS balance FROM customers WHERE id = ${id}
      `,
    )
    return Number(row!.balance)
  }

  const stock = async (): Promise<number> => {
    const [row] = await inTenant(
      (tx) => tx<{ stock: number }[]>`SELECT stock FROM products WHERE id = ${coffee}`,
    )
    return row!.stock
  }

  async function expectBooksToMatch(): Promise<void> {
    const wrong = await inTenant(async (tx) => {
      const titles = await tx`
        WITH titles AS (
          SELECT id, status, settled_amount_cents FROM receivables
          UNION ALL SELECT id, status, settled_amount_cents FROM payables
        )
        SELECT t.id, t.status, t.settled_amount_cents,
               COALESCE(sum(s.amount_cents), 0) AS settlements
          FROM titles t LEFT JOIN settlements s ON t.id IN (s.receivable_id, s.payable_id)
         GROUP BY t.id, t.status, t.settled_amount_cents
        HAVING t.settled_amount_cents <> COALESCE(sum(s.amount_cents), 0)
            OR (t.status = 'cancelled' AND COALESCE(sum(s.amount_cents), 0) <> 0)
      `
      const customers = await tx`
        SELECT c.id, c.wallet_balance_cents, COALESCE(d.owed, 0) AS owed
          FROM customers c
          LEFT JOIN (SELECT customer_id, sum(amount_cents - settled_amount_cents) AS owed
                       FROM receivables WHERE is_customer_debt AND status <> 'cancelled'
                      GROUP BY customer_id) d ON d.customer_id = c.id
         WHERE c.wallet_balance_cents <> COALESCE(d.owed, 0)
      `
      return [...titles, ...customers]
    })
    expect(wrong, 'as contas tem de fechar').toEqual([])
  }

  beforeAll(async () => {
    await migrate(MIGRATION_URL!)
    admin = postgres(DATABASE_URL!, { max: 3, onnotice: () => {} })
    application = await conectarComoAplicacao(admin, DATABASE_URL!, {
      max: PARALLEL * 2,
      connection: { application_name: APPLICATION },
    })
    sql = application.sql
  }, 90_000)

  /* Loja nova por teste: as contas da loja inteira sao a prova. */
  beforeEach(async () => {
    companyId = randomUUID()
    userId = randomUUID()
    coffee = randomUUID()
    const cnpj = cnpjDeTeste('5')
    await inTenant(async (tx) => {
      await tx`
        INSERT INTO companies (id, legal_name, cnpj, email, phone)
        VALUES (${companyId}, 'Loja Uma Vez So', ${cnpj}, ${`o@${cnpj}.local`}, '41999990000')
      `
      await tx`INSERT INTO users (id, name, email) VALUES (${userId}, 'Dona', ${`o${userId}@local`})`
      await tx`
        INSERT INTO company_users (company_id, user_id, role) VALUES (${companyId}, ${userId}, 'owner')
      `
      await tx`
        INSERT INTO products (id, company_id, description, internal_code, unit_of_measure,
                              sale_price_cents, cost_price_cents, stock)
        VALUES (${coffee}, ${companyId}, 'Cafe', 'CAF', 'un', 1000, 600, 100)
      `
    })
    customerId = await newCustomer()
  })

  afterAll(async () => {
    await application?.encerrar()
    await admin?.end({ timeout: 5 })
  })

  describe('ao mesmo tempo — TRI-034', () => {
    it('recebivel: so uma baixa total entra, e o fiado desce uma vez', async () => {
      const title = await debt(5000)

      const { done, refused } = await meetAt(
        'receivables',
        title,
        times(PARALLEL, () => receive(title, 5000)),
      )

      expect(done).toBe(1)
      expectRefusals(refused, PARALLEL - 1)
      expect(await amounts(title)).toEqual([5000])
      expect(await walletOf()).toBe(0)
      await expectBooksToMatch()
    })

    it('conta a pagar: so uma baixa total entra', async () => {
      const title = await bill(5000)

      const { done, refused } = await meetAt(
        'payables',
        title,
        times(PARALLEL, () => pay(title, 5000)),
      )

      expect(done).toBe(1)
      expectRefusals(refused, PARALLEL - 1)
      expect(await amounts(title)).toEqual([5000])
      await expectBooksToMatch()
    })

    it('baixas parciais: entram so as que cabem no saldo', async () => {
      const title = await debt(5000)
      const payable = await bill(5000)

      const received = await meetAt(
        'receivables',
        title,
        times(PARALLEL, () => receive(title, 2000)),
      )
      const paid = await meetAt(
        'payables',
        payable,
        times(PARALLEL, () => pay(payable, 2000)),
      )

      for (const [{ done, refused }, id] of [
        [received, title],
        [paid, payable],
      ] as const) {
        expect(done).toBe(2)
        expectRefusals(refused, PARALLEL - 2)
        expect(await amounts(id)).toEqual([2000, 2000])
      }
      expect(await walletOf()).toBe(1000)
      await expectBooksToMatch()
    })

    it('o mesmo aviso de pagamento, repetido no mesmo instante, baixa cada titulo uma vez', async () => {
      const first = await debt(5000)
      const second = await debt(3000)
      const reference = await paymentLink([
        { receivableId: first, amountCents: 5000 },
        { receivableId: second, amountCents: 3000 },
      ])

      const { refused } = await meetAt(
        'receivables',
        first,
        times(PARALLEL, () => notify(reference, 8000, 'evt_1')),
      )

      /* Repetir o aviso nao e erro: responder 409 faria o provedor insistir. */
      expect(refused).toEqual([])
      expect(await amounts(first)).toEqual([5000])
      expect(await amounts(second)).toEqual([3000])
      expect(await walletOf()).toBe(0)
      await expectBooksToMatch()
    })

    it('o aviso de uma cobranca parcial nao entra duas vezes no saldo que sobrou', async () => {
      const title = await debt(10_000)
      const reference = await paymentLink([{ receivableId: title, amountCents: 5000 }])

      await meetAt('receivables', title, [
        () => notify(reference, 5000, 'evt_confirmado'),
        () => notify(reference, 5000, 'evt_recebido'),
      ])

      expect(await amounts(title)).toEqual([5000])
      await expectBooksToMatch()
    })

    it('aviso de pagamento contra a baixa a mao: o dinheiro entra uma vez', async () => {
      const title = await debt(5000)
      const reference = await paymentLink([{ receivableId: title, amountCents: 5000 }])

      let notice: Promise<unknown> | undefined
      const { refused } = await meetAt('receivables', title, [
        () => (notice = notify(reference, 5000, 'evt_1')),
        () => receive(title, 5000),
      ])

      /* Quem chega depois encontra o titulo quitado. A lojista ouve isso; o provedor
         nao, porque repetiria o aviso para sempre — NR-440. */
      await expect(notice).resolves.toMatchObject({ status: 'settled' })
      expectRefusals(refused, refused.length)
      expect(await amounts(title)).toEqual([5000])
      expect(await chargeStatus(reference)).toBe('paid')
      await expectBooksToMatch()
    })

    it('aviso atrasado, repetido junto: baixa so o que falta e explica uma vez — NR-440', async () => {
      const [paid, partly, open] = [await debt(5000), await debt(4000), await debt(3000)]
      await receive(paid, 5000)
      await receive(partly, 1500)
      const reference = await paymentLink([
        { receivableId: paid, amountCents: 5000 },
        { receivableId: partly, amountCents: 4000 },
        { receivableId: open, amountCents: 3000 },
      ])

      const { refused } = await meetAt(
        'receivables',
        paid,
        times(PARALLEL, () => notify(reference, 12_000, 'evt_1')),
      )

      expect(refused).toEqual([])
      expect(await amounts(paid)).toEqual([5000])
      expect((await amounts(partly)).toSorted()).toEqual([1500, 2500])
      expect(await amounts(open)).toEqual([3000])
      expect(await chargeStatus(reference)).toBe('paid')
      expect(await walletOf()).toBe(0)

      const explained = await inTenant(
        (tx) => tx<{ entity_id: string }[]>`
          SELECT entity_id FROM audit_logs
           WHERE after ? 'paymentLink' AND channel = 'job'
        `,
      )
      expect(explained.map((entry) => entry.entity_id).toSorted()).toEqual(
        [paid, partly].toSorted(),
      )
      await expectBooksToMatch()

      /* O provedor insiste com outro aviso, dias depois. */
      expect(await notify(reference, 12_000, 'evt_2')).toMatchObject({ status: 'ignored' })
      await expectBooksToMatch()
    })

    it('conciliacao do extrato contra a baixa a mao: o dinheiro entra uma vez', async () => {
      const title = await debt(5000)
      const [line] = await statement([{ direction: 'credit', amountCents: 5000 }])

      await meetAt('receivables', title, [
        () => confirm([{ transactionId: line!, entryId: title }]),
        () => receive(title, 5000),
      ])

      expect(await amounts(title)).toEqual([5000])
      await expectBooksToMatch()
    })

    it('duas conciliacoes com os mesmos clientes em ordem trocada nao se travam', async () => {
      const other = await newCustomer()
      for (let round = 0; round < 8; round++) {
        const titles = await Promise.all([
          debt(1000, customerId),
          debt(1000, other),
          debt(1000, other),
          debt(1000, customerId),
        ])
        const lines = await statement(
          titles.map(() => ({ direction: 'credit', amountCents: 1000 })),
        )
        const pair = (i: number) => ({ transactionId: lines[i]!, entryId: titles[i]! })

        const { refused } = await race([
          confirm([pair(0), pair(1)]),
          confirm([pair(2), pair(3)]),
          receive(titles[1]!, 500),
          receive(titles[3]!, 500),
        ])

        /* A baixa a mao pode chegar depois da conciliacao, e ai e recusada. */
        expectRefusals(refused, refused.length)
      }
      await expectBooksToMatch()
    })

    it('dois estornos da mesma baixa: a divida volta uma vez', async () => {
      const title = await debt(5000)
      const payable = await bill(5000)
      const received = await receive(title, 5000)
      const paid = await pay(payable, 5000)

      const receivables = await meetAt(
        'receivables',
        title,
        times(PARALLEL, () => reverse(received.id)),
      )
      const payables = await meetAt(
        'payables',
        payable,
        times(PARALLEL, () => reverse(paid.id)),
      )

      for (const { done, refused } of [receivables, payables]) {
        expect(done).toBe(1)
        expect(refused).toHaveLength(PARALLEL - 1)
        for (const error of refused) {
          expect(error).toMatchObject({ message: 'Esta baixa já foi estornada.' })
        }
      }
      expect(await amounts(title)).toEqual([5000, -5000])
      expect(await walletOf()).toBe(5000)
      await expectBooksToMatch()
    })

    it('estorno junto com outra baixa: as duas contam', async () => {
      const title = await debt(5000)
      const first = await receive(title, 2000)

      const { refused } = await meetAt('receivables', title, [
        () => reverse(first.id),
        () => receive(title, 3000),
      ])

      expect(refused).toEqual([])
      expect((await amounts(title)).sort((a, b) => a - b)).toEqual([-2000, 2000, 3000])
      expect(await walletOf()).toBe(2000)
      await expectBooksToMatch()
    })

    it('desfazer a conciliacao junto com o estorno a mao: estorna uma vez', async () => {
      const title = await debt(5000)
      const [line] = await statement([{ direction: 'credit', amountCents: 5000 }])
      const { order } = await confirm([{ transactionId: line!, entryId: title }])

      const { refused } = await meetAt('receivables', title, [
        () => reverse(order[0]!.settlementId!),
        () =>
          undoReconciliation(reconciliation(), context(), {
            transactionId: line!,
            reason: 'casou errado',
          }),
      ])

      expectRefusals(refused, 1)
      expect(await amounts(title)).toEqual([5000, -5000])
      await expectBooksToMatch()
    })
  })

  describe('contra quem cancela, devolve ou corrige — TRI-034', () => {
    it('cancelar a venda junto com a baixa: so um vale', async () => {
      const { saleId, titleId } = await walletSale()

      const { done, refused } = await meetAt('receivables', titleId, [
        () => cancel(saleId),
        () => receive(titleId, 3000),
      ])

      expect(done).toBe(1)
      expectRefusals(refused, 1)
      expect(await walletOf()).toBe(0)
      await expectBooksToMatch()
    })

    it('cancelar a venda duas vezes: estoque e fiado voltam uma vez', async () => {
      const { saleId, titleId } = await walletSale()

      const { done, refused } = await meetAt(
        'receivables',
        titleId,
        times(2, () => cancel(saleId)),
      )

      expect(done).toBe(1)
      expectRefusals(refused, 1)
      expect(await stock()).toBe(100)
      expect(await walletOf()).toBe(0)
      await expectBooksToMatch()
    })

    it('devolver parte da venda junto com a baixa: so um vale', async () => {
      const { saleId, titleId } = await walletSale()

      const { done, refused } = await meetAt('receivables', titleId, [
        () => giveBack(saleId, 1),
        () => receive(titleId, 3000),
      ])

      expect(done).toBe(1)
      expectRefusals(refused, 1)
      await expectBooksToMatch()
    })

    it('duas devolucoes juntas: as duas contam', async () => {
      const { saleId, titleId } = await walletSale()

      const { refused } = await meetAt(
        'receivables',
        titleId,
        times(2, () => giveBack(saleId, 1)),
      )

      expect(refused).toEqual([])
      expect(await stock()).toBe(99)
      expect(await walletOf()).toBe(1000)
      await expectBooksToMatch()
    })

    it('corrigir ou cancelar a conta junto com a baixa nao perde nenhum dos dois', async () => {
      const edited = await debt(5000)
      const cancelled = await debt(5000)
      const payable = await bill(5000)
      const receivables = { uow: createManualReceivableUnitOfWork(sql) }

      await meetAt('receivables', edited, [
        () => updateReceivable(receivables, context(), edited, { amountCents: 4000 }),
        () => receive(edited, 4000),
      ])
      const receiving = await meetAt('receivables', cancelled, [
        () => cancelReceivable(receivables, context(), cancelled, { reason: 'lancado errado' }),
        () => receive(cancelled, 5000),
      ])
      const paying = await meetAt('payables', payable, [
        () =>
          cancelPayable({ uow: createPayableUnitOfWork(sql) }, context(), payable, {
            reason: 'lancado errado',
          }),
        () => pay(payable, 5000),
      ])

      for (const { done, refused } of [receiving, paying]) {
        expect(done).toBe(1)
        expectRefusals(refused, 1)
      }
      await expectBooksToMatch()
    })

    it('vender, cancelar e receber do mesmo cliente nao se travam', async () => {
      for (let round = 0; round < 8; round++) {
        const { saleId } = await walletSale()
        const title = await debt(1000)
        const { refused } = await race([cancel(saleId), walletSale(), receive(title, 1000)])
        expect(refused).toEqual([])
      }
      await expectBooksToMatch()
    })
  })

  describe('a mesma tentativa, repetida — TRI-035', () => {
    const newKey = () => `baixa-${randomUUID()}`

    it('a baixa parcial repetida, junto ou depois, e a mesma baixa', async () => {
      const title = await debt(5000)
      const key = newKey()

      const together = await Promise.all(
        Array.from({ length: PARALLEL }, () => receive(title, 2000, { key })),
      )
      const later = await receive(title, 2000, { key })

      expect(new Set([...together, later].map((s) => s.id)).size).toBe(1)
      expect(together.filter((s) => !s.replayed)).toHaveLength(1)
      expect(later).toMatchObject({ replayed: true, amountCents: 2000, receivableId: title })
      expect(await amounts(title)).toEqual([2000])
      expect(await walletOf()).toBe(3000)
      await expectBooksToMatch()
    })

    it('na conta a pagar, e na baixa que quitou o titulo, tambem', async () => {
      const title = await bill(5000)
      const key = newKey()

      const first = await pay(title, 5000, key)
      const again = await pay(title, 5000, key)

      expect(first.replayed).toBe(false)
      expect(again).toMatchObject({ id: first.id, replayed: true })
      expect(await amounts(title)).toEqual([5000])
    })

    it('mesma chave com outro conteudo e recusada, e a mensagem diz o que entrou', async () => {
      const title = await debt(5000)
      const other = await debt(5000)
      const key = newKey()
      await receive(title, 2000, { key })

      for (const attempt of [
        () => receive(title, 3000, { key }),
        () => receive(title, 2000, { key, method: 'cash' }),
        () => receive(title, 2000, { key, settledOn: '2026-12-22' }),
        () => receive(other, 2000, { key }),
      ]) {
        await expect(attempt()).rejects.toMatchObject({
          code: 'CONFLICT',
          message: expect.stringMatching(/R\$\s20,00.*23\/12\/2026/u),
        })
      }
      expect(await amounts(title)).toEqual([2000])
      expect(await amounts(other)).toEqual([])
    })

    it('baixa recusada nao gasta a chave', async () => {
      const title = await debt(5000)
      const key = newKey()

      await expect(receive(title, 9000, { key })).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
      })
      expect(await receive(title, 5000, { key })).toMatchObject({ replayed: false })
      expect(await amounts(title)).toEqual([5000])
    })

    it('sem chave, como o cliente antigo, duas parciais sao duas baixas', async () => {
      const title = await debt(5000)
      await receive(title, 2000)
      await receive(title, 2000)
      expect(await amounts(title)).toEqual([2000, 2000])
      await expectBooksToMatch()
    })

    it('a mesma chave em outra loja nao tem nada a ver com esta', async () => {
      const title = await debt(5000)
      const key = newKey()
      const mine = await receive(title, 2000, { key })
      const neighbour = randomUUID()
      const cnpj = cnpjDeTeste('5')
      await withTenant(
        sql,
        neighbour,
        (tx) => tx`
          INSERT INTO companies (id, legal_name, cnpj, email, phone)
          VALUES (${neighbour}, 'Vizinha', ${cnpj}, ${`w@${cnpj}.local`}, '41999990000')
        `,
      )
      companyId = neighbour
      customerId = await newCustomer()
      const theirs = await receive(await debt(5000), 2000, { key })

      expect(theirs.replayed).toBe(false)
      expect(theirs.id).not.toBe(mine.id)
    })

    it('aviso que falhou no meio da lista retoma do titulo que faltou', async () => {
      const titles = [await debt(1000), await debt(1000)]
      const reference = await paymentLink(
        titles.map((receivableId) => ({ receivableId, amountCents: 1000 })),
      )
      /* O banco cai entre um titulo e o outro. */
      const { uow: real } = uow()
      let transactions = 0
      const failing: typeof real = {
        transaction: (company, work) =>
          (transactions += 1) === 2
            ? Promise.reject(new Error('banco fora'))
            : real.transaction(company, work),
      }

      await expect(notify(reference, 2000, 'evt_1', { uow: failing })).rejects.toThrow('banco fora')
      expect(await chargeStatus(reference)).toBe('pending')

      expect(await notify(reference, 2000, 'evt_1')).toMatchObject({
        status: 'settled',
        titulosBaixados: 1,
      })
      for (const title of titles) expect(await amounts(title)).toEqual([1000])
      await expectBooksToMatch()
    })
  })

  it('titulo que existe em outra loja continua nao encontrado', async () => {
    const title = await debt(5000)
    companyId = randomUUID()
    await expect(receive(title, 5000)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })
})
