import {
  CANCELLED_AT_PROVIDER,
  ErroDeIntegracao,
  type InvoiceConsultation,
  type InvoiceIssueResult,
  type InvoiceRejection,
  type IssueInvoiceRequest,
  LOCAL_REJECTION_CODES,
} from '@na-regua/contracts'
import { isAppError } from '../app-error.js'
import type { InvoiceIssuer } from '../ports/invoice-issuer.js'
import type { InvoiceRequestKey, InvoiceRequestStore } from '../ports/invoice-request.js'
import type { SaleFiscalReader } from '../ports/sale-fiscal.js'
import type { UsageRecorder } from '../ports/usage-events.js'
import { recordInvoiceOutcome } from './invoice-usage.js'
import { buildInvoiceRequest } from './request-invoice.js'

/**
 * Enviar a NFC-e pedida — TRI-038, TRI-039, NR-426.
 *
 * A ordem e a garantia: pede a vez, pergunta ao provedor se algum envio anterior
 * chegou la, carimba, e so entao envia. O carimbo e a ultima porta: se o estorno
 * retirou o pedido antes dele, nada sai.
 */

export type IssueInvoiceDeps = {
  readonly requests: Pick<
    InvoiceRequestStore,
    'beginSending' | 'markSent' | 'endSending' | 'closeNotSent' | 'save'
  >
  readonly invoices: Pick<InvoiceIssuer, 'issue' | 'consult'>
  readonly now: () => Date
  /** Conta o que aconteceu, depois de gravado — FR-030. Sem ela, nada e medido. */
  readonly usage?: UsageRecorder | undefined
}

export type InvoiceJob = InvoiceRequestKey & { readonly requestedBy: string | null }

export type InvoiceJobOutcome =
  | InvoiceIssueResult
  /** O pedido nao vale mais: a venda foi estornada, ou a nota ja tem desfecho. */
  | { readonly status: 'nothing-to-do' }
  /** Retirada pelo estorno, e o ultimo envio e recente demais para dizer que nao saiu. */
  | { readonly status: 'awaiting-provider' }

export const NOT_SENT: InvoiceRejection = {
  code: LOCAL_REJECTION_CODES.notSent,
  message: 'O pedido da nota foi retirado antes de chegar à SEFAZ. Nada foi emitido.',
}

/** Quando `buildRequest` recusa, o pedido termina com o motivo a vista, se nada saiu. */
export async function issueInvoiceJob(
  deps: IssueInvoiceDeps,
  job: InvoiceJob,
  buildRequest: () => Promise<IssueInvoiceRequest>,
): Promise<InvoiceJobOutcome> {
  const turn = await deps.requests.beginSending(job)
  if (turn.status === 'denied') return { status: 'nothing-to-do' }
  if (turn.status === 'busy') throw unresolved('Já há um envio desta nota em andamento.')

  try {
    let oldRefusal: InvoiceRejection | undefined
    if (turn.lastSentAt !== null) {
      const found = await findAtProvider(deps, job, turn.lastSentAt)
      if (found.settled !== undefined) return found.settled
      oldRefusal = found.oldRefusal
    }
    if (turn.isWithdrawn) return await close(deps, job, oldRefusal ?? NOT_SENT)

    const request = await requestOrRefusal(buildRequest)
    if ('refusal' in request) return await close(deps, job, request.refusal)

    const sentAt = await deps.requests.markSent(job)
    if (sentAt === undefined) return { status: 'nothing-to-do' }
    return await deps.invoices.issue({ ...request, sentAt })
  } finally {
    /* A vez vence sozinha: nao devolver so atrasa, e nao pode esconder o erro do envio. */
    await deps.requests.endSending(job).catch(() => undefined)
  }
}

/**
 * O pedido refeito da venda na hora do envio. O que esta na fila e uma copia de quando a
 * nota foi pedida, e a venda pode ter sido devolvida em parte desde entao. Se a devolucao
 * chegar DEPOIS desta leitura, ela retira o pedido, e o carimbo recusa — TRI-094.
 */
export const invoiceRequestFromSale = async (
  sales: SaleFiscalReader,
  job: InvoiceJob,
): Promise<IssueInvoiceRequest> =>
  buildInvoiceRequest(await sales.forInvoice(job.companyId, job.saleId), job)

/**
 * O que houve com os envios anteriores. Sem `settled`, nada saiu: o provedor nao a
 * conhece, ou recusou uma versao que o lojista ja pode ter corrigido (`oldRefusal`).
 */
async function findAtProvider(
  deps: IssueInvoiceDeps,
  job: InvoiceJob,
  lastSentAt: string,
): Promise<{
  readonly settled?: InvoiceIssueResult
  readonly oldRefusal?: InvoiceRejection
}> {
  const { companyId, saleId } = job
  const found = await deps.invoices.consult({ companyId, saleId })
  if (found === undefined) return {}
  if (found.status === 'processing') throw unresolved('A SEFAZ ainda está processando a nota.')
  if (found.status === 'rejected') return { oldRefusal: found.rejection }

  const saved = await deps.requests.save({
    companyId,
    saleId,
    resultado: outcomeFound(found, lastSentAt),
  })
  if (saved.isNew) recordInvoiceOutcome(deps.usage, momentOf(deps, job), saved.resultado.status)
  return { settled: saved.resultado }
}

/** A nota achada saiu no ultimo envio, e nao agora: o prazo do cancelamento conta dali. */
export const outcomeFound = (
  found: Exclude<InvoiceConsultation, { status: 'processing' | 'rejected' }>,
  lastSentAt: string,
): InvoiceIssueResult =>
  found.status === 'cancelled'
    ? { status: 'rejected', rejection: CANCELLED_AT_PROVIDER }
    : { ...found, issuedAt: lastSentAt }

async function close(
  deps: IssueInvoiceDeps,
  job: InvoiceJob,
  rejection: InvoiceRejection,
): Promise<InvoiceJobOutcome> {
  const isClosed = await deps.requests.closeNotSent(job.companyId, job.saleId, rejection)
  return isClosed ? { status: 'rejected', rejection } : { status: 'awaiting-provider' }
}

async function requestOrRefusal(
  buildRequest: () => Promise<IssueInvoiceRequest>,
): Promise<IssueInvoiceRequest | { readonly refusal: InvoiceRejection }> {
  try {
    return await buildRequest()
  } catch (error) {
    if (!isAppError(error)) throw error
    return { refusal: { code: LOCAL_REJECTION_CODES.validation, message: error.message } }
  }
}

const unresolved = (message: string) =>
  new ErroDeIntegracao(message, { provedor: 'focusnfe', operacao: 'emitir NFC-e' })

/** O job nao tem sessao: a pessoa e a hora sao as do pedido, para o Super Admin nao contar. */
const momentOf = (deps: IssueInvoiceDeps, job: InvoiceJob) => ({
  companyId: job.companyId,
  userId: job.requestedBy,
  now: deps.now(),
  requestedAt: new Date(job.requestedAt),
})

export type ResumeInvoicesDeps = Omit<IssueInvoiceDeps, 'requests'> & {
  readonly requests: IssueInvoiceDeps['requests'] & Pick<InvoiceRequestStore, 'listPending'>
  readonly sales: SaleFiscalReader
}

export type ResumedInvoices = {
  readonly resolved: number
  readonly stillPending: number
  /** Autorizada la fora e so agora descoberta, com a venda ja estornada. Pede gente. */
  readonly authorizedAfterReversal: readonly string[]
}

/**
 * Retoma as notas paradas de uma loja — TRI-039.
 *
 * A fila tenta cinco vezes e desiste; um job tambem some se o Redis for limpo. A
 * pendencia mora no banco, e e daqui que ela volta a andar.
 */
export async function resumePendingInvoices(
  deps: ResumeInvoicesDeps,
  companyId: string,
): Promise<ResumedInvoices> {
  const pending = await deps.requests.listPending(companyId)
  const authorizedAfterReversal: string[] = []
  let resolved = 0

  for (const { saleId, requestedAt, requestedBy, isSaleReversed } of pending) {
    let outcome: InvoiceJobOutcome
    try {
      outcome = await issueInvoiceJob(deps, { companyId, saleId, requestedAt, requestedBy }, () =>
        invoiceRequestFromSale(deps.sales, { companyId, saleId, requestedAt, requestedBy }),
      )
    } catch {
      /* Provedor fora para uma, fora para todas desta loja. A lista vem da mexida ha
         mais tempo, entao a proxima volta comeca por outra. */
      break
    }
    if (outcome.status === 'awaiting-provider') continue
    resolved += 1
    if (isSaleReversed && (outcome.status === 'authorized' || outcome.status === 'contingency')) {
      authorizedAfterReversal.push(saleId)
    }
  }

  return { resolved, stillPending: pending.length - resolved, authorizedAfterReversal }
}
