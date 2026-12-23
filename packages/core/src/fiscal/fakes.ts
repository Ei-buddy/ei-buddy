import type { InvoiceIssueResult, InvoiceRejection } from '@na-regua/contracts'
import type { CompanyId } from '../context.js'
import {
  type InvoiceRequestKey,
  type InvoiceRequestStore,
  JANELA_DO_ENVIO_MS,
  type OpenedInvoiceRequest,
  type PendingInvoiceRequest,
  type SendingTurn,
  VEZ_DE_ENVIAR_MS,
} from '../ports/invoice-request.js'
import type { SaleInvoiceState, SituacaoDaNfce } from '../ports/sale-fiscal.js'

type Stored = {
  readonly companyId: CompanyId
  readonly saleId: string
  requestedAt: string
  requestedBy: string | null
  lastSentAt: number | null
  sendingSince: number | null
  isWithdrawn: boolean
  touchedAt: number
  outcome: InvoiceIssueResult | 'processing' | 'cancelled'
}

type Invoice = {
  readonly companyId: CompanyId
  readonly saleId: string
  readonly resultado: InvoiceIssueResult
}

/**
 * A guarda da NFC-e em memoria, com as regras da do banco: o pedido, o carimbo do
 * envio e o desfecho na mesma linha. As CORRIDAS nao se provam aqui, e sim no
 * Postgres (`packages/db/src/invoice-request-races.test.ts`).
 */
export class InMemoryInvoices implements InvoiceRequestStore, SaleInvoiceState {
  private readonly rows = new Map<string, Stored>()
  readonly reversedSales = new Set<string>()

  constructor(private readonly now: () => Date = () => new Date()) {}

  async open(
    companyId: CompanyId,
    saleId: string,
    request: { readonly requestedAt: Date; readonly requestedBy: string | null },
  ): Promise<OpenedInvoiceRequest> {
    if (this.reversedSales.has(saleId)) return { status: 'sale-reversed' }

    const row = this.find(companyId, saleId)
    if (row?.outcome === 'processing') {
      row.isWithdrawn = false
      return {
        status: 'already-open',
        requestedAt: row.requestedAt,
        requestedBy: row.requestedBy,
      }
    }
    if (row !== undefined && !isRejected(row)) return { status: 'settled' }

    const requestedAt = request.requestedAt.toISOString()
    this.put(companyId, saleId, { requestedAt, requestedBy: request.requestedBy, lastSentAt: null })
    return { status: 'opened', requestedAt, requestedBy: request.requestedBy }
  }

  async beginSending(
    key: InvoiceRequestKey & { readonly requestedBy: string | null },
  ): Promise<SendingTurn> {
    const isReversed = this.reversedSales.has(key.saleId)
    const row = this.find(key.companyId, key.saleId)
    if (row === undefined) {
      if (isReversed) return { status: 'denied' }
      const adopted = this.put(key.companyId, key.saleId, {
        requestedAt: key.requestedAt,
        requestedBy: key.requestedBy,
        lastSentAt: Date.parse(key.requestedAt),
      })
      adopted.sendingSince = this.time()
      return { status: 'granted', lastSentAt: key.requestedAt, isWithdrawn: false }
    }

    if (row.outcome !== 'processing' || !isSameRequest(row, key)) return { status: 'denied' }
    if (row.sendingSince !== null && this.time() - row.sendingSince < VEZ_DE_ENVIAR_MS) {
      return { status: 'busy' }
    }
    row.sendingSince = this.time()
    row.touchedAt = this.time()
    return {
      status: 'granted',
      lastSentAt: isoOf(row.lastSentAt),
      isWithdrawn: isReversed || row.isWithdrawn,
    }
  }

  async markSent(key: InvoiceRequestKey): Promise<string | undefined> {
    const row = this.pending(key.companyId, key.saleId)
    if (row === undefined || row.isWithdrawn || !isSameRequest(row, key)) return undefined
    row.lastSentAt = this.time()
    row.touchedAt = this.time()
    return new Date(row.lastSentAt).toISOString()
  }

  async endSending(key: InvoiceRequestKey): Promise<void> {
    const row = this.find(key.companyId, key.saleId)
    if (row !== undefined && isSameRequest(row, key)) row.sendingSince = null
  }

  async withdraw(
    companyId: CompanyId,
    saleId: string,
  ): Promise<{ readonly lastSentAt: string | null } | undefined> {
    const row = this.pending(companyId, saleId)
    if (row === undefined) return undefined
    row.isWithdrawn = true
    return { lastSentAt: isoOf(row.lastSentAt) }
  }

  async closeNotSent(
    companyId: CompanyId,
    saleId: string,
    rejection: InvoiceRejection,
  ): Promise<boolean> {
    const row = this.pending(companyId, saleId)
    if (row === undefined) return false
    if (row.lastSentAt !== null && this.time() - row.lastSentAt <= JANELA_DO_ENVIO_MS) return false
    row.outcome = { status: 'rejected', rejection }
    return true
  }

  async listPending(companyId: CompanyId): Promise<readonly PendingInvoiceRequest[]> {
    return [...this.rows.values()]
      .filter((r) => r.companyId === companyId && r.outcome === 'processing')
      .filter((r) => this.time() - r.touchedAt > JANELA_DO_ENVIO_MS)
      .sort((a, b) => a.touchedAt - b.touchedAt)
      .map((r) => ({
        saleId: r.saleId,
        requestedAt: r.requestedAt,
        requestedBy: r.requestedBy,
        isSaleReversed: this.reversedSales.has(r.saleId),
      }))
  }

  async situationOf(companyId: CompanyId, saleId: string): Promise<SituacaoDaNfce | undefined> {
    const row = this.find(companyId, saleId)
    if (row === undefined) return undefined
    if (row.outcome === 'cancelled') return { status: 'cancelled' }
    if (row.outcome === 'processing') {
      return {
        status: 'processing',
        requestedAt: row.requestedAt,
        isWithdrawn: row.isWithdrawn,
      }
    }
    return row.outcome.status === 'rejected'
      ? { status: 'rejected', rejection: row.outcome.rejection }
      : { status: row.outcome.status }
  }

  async save(invoice: Invoice): Promise<Invoice & { readonly isNew: boolean }> {
    const { companyId, saleId, resultado } = invoice
    const row = this.find(companyId, saleId)
    const isReplaceable =
      row === undefined ||
      row.outcome === 'processing' ||
      (isRejected(row) && resultado.status !== 'rejected')
    if (!isReplaceable) {
      return { companyId, saleId, resultado: documentOf(row) ?? resultado, isNew: false }
    }
    const stored =
      row ??
      this.put(companyId, saleId, {
        requestedAt: this.now().toISOString(),
        requestedBy: null,
        lastSentAt: null,
      })
    stored.outcome = resultado
    return { ...invoice, isNew: true }
  }

  async findBySale(companyId: CompanyId, saleId: string): Promise<Invoice | undefined> {
    const row = this.find(companyId, saleId)
    const resultado = row === undefined ? undefined : documentOf(row)
    return resultado === undefined ? undefined : { companyId, saleId, resultado }
  }

  async findByAccessKey(companyId: CompanyId, accessKey: string): Promise<Invoice | undefined> {
    const row = this.byAccessKey(companyId, accessKey)
    return row === undefined ? undefined : this.findBySale(companyId, row.saleId)
  }

  async listContingency(companyId: CompanyId): Promise<readonly Invoice[]> {
    return [...this.rows.values()].flatMap((row) => {
      const resultado = documentOf(row)
      return row.companyId === companyId && resultado?.status === 'contingency'
        ? [{ companyId, saleId: row.saleId, resultado }]
        : []
    })
  }

  async markAuthorized(
    companyId: CompanyId,
    saleId: string,
    resultado: InvoiceIssueResult,
  ): Promise<boolean> {
    const row = this.find(companyId, saleId)
    if (row === undefined || documentOf(row)?.status !== 'contingency') return false
    row.outcome = resultado
    return true
  }

  async markCancelled(companyId: CompanyId, accessKey: string): Promise<void> {
    const row = this.byAccessKey(companyId, accessKey)
    if (row !== undefined) row.outcome = 'cancelled'
  }

  private time(): number {
    return this.now().getTime()
  }

  private find(companyId: CompanyId, saleId: string): Stored | undefined {
    return this.rows.get(`${companyId}:${saleId}`)
  }

  private pending(companyId: CompanyId, saleId: string): Stored | undefined {
    const row = this.find(companyId, saleId)
    return row?.outcome === 'processing' ? row : undefined
  }

  private byAccessKey(companyId: CompanyId, accessKey: string): Stored | undefined {
    return [...this.rows.values()].find((row) => {
      const document = documentOf(row)
      return (
        row.companyId === companyId &&
        document !== undefined &&
        document.status !== 'rejected' &&
        document.accessKey === accessKey
      )
    })
  }

  private put(
    companyId: CompanyId,
    saleId: string,
    request: Pick<Stored, 'requestedAt' | 'requestedBy' | 'lastSentAt'>,
  ): Stored {
    const row: Stored = {
      companyId,
      saleId,
      ...request,
      sendingSince: null,
      isWithdrawn: false,
      touchedAt: this.time(),
      outcome: 'processing',
    }
    this.rows.set(`${companyId}:${saleId}`, row)
    return row
  }
}

const documentOf = (row: Stored): InvoiceIssueResult | undefined =>
  row.outcome === 'processing' || row.outcome === 'cancelled' ? undefined : row.outcome

const isRejected = (row: Stored): boolean => documentOf(row)?.status === 'rejected'

const isSameRequest = (row: Stored, key: InvoiceRequestKey): boolean =>
  Date.parse(row.requestedAt) === Date.parse(key.requestedAt)

const isoOf = (time: number | null): string | null =>
  time === null ? null : new Date(time).toISOString()
