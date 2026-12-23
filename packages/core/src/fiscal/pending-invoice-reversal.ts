import { ErroDeIntegracao } from '@na-regua/contracts'
import { AppError } from '../app-error.js'
import type { ExecutionContext } from '../context.js'
import type { InvoiceIssuer } from '../ports/invoice-issuer.js'
import type { InvoiceRequestStore } from '../ports/invoice-request.js'
import {
  ESPERA_MAXIMA_DO_PROVEDOR_MS,
  type PendingInvoice,
  type PendingInvoiceWriter,
} from '../ports/pending-invoice.js'
import type { ServiceInvoiceIssuer, ServiceInvoiceRepository } from '../ports/service-invoice.js'
import type { UsageRecorder } from '../ports/usage-events.js'
import { recordInvoiceOutcome } from './invoice-usage.js'
import { NOT_SENT, outcomeFound } from './issue-invoice.js'

/**
 * Estornar uma venda com nota a caminho — TRI-038, NR-426.
 *
 * - **Nunca enviada:** o pedido e retirado na MESMA transacao do estorno. Nada saiu
 *   e nada sai.
 * - **Ja enviada:** a transacao e desfeita, os envios param, e o provedor diz o que
 *   aconteceu. So entao o estorno tenta de novo, ja sabendo a resposta.
 * - **Sem resposta:** o estorno e recusado e diz o que fazer. Recusar custa minutos
 *   a loja; aceitar custaria uma nota valendo de uma venda desfeita.
 */

export type PendingInvoiceDeps = {
  readonly nfce: {
    readonly requests: Pick<InvoiceRequestStore, 'withdraw' | 'closeNotSent' | 'save'>
    readonly issuer: Pick<InvoiceIssuer, 'consult'>
  }
  readonly nfse: {
    readonly requests: Pick<ServiceInvoiceRepository, 'withdraw' | 'closeNotSent' | 'record'>
    readonly issuer: Pick<ServiceInvoiceIssuer, 'consult'>
  }
  readonly usage?: UsageRecorder | undefined
}

type Verdict = 'resolved' | 'sending' | 'processing' | 'unreachable'

/** Desfaz a transacao do estorno para perguntar ao provedor fora dela. */
class InvoiceStillPending extends Error {
  constructor(readonly invoice: PendingInvoice) {
    super('Nota enviada e ainda sem resposta.')
  }
}

/**
 * Chamado DENTRO da transacao, depois das outras recusas: so se mexe na nota de um
 * estorno que vai mesmo acontecer.
 */
export async function withdrawPendingInvoices(
  tx: PendingInvoiceWriter,
  sale: { readonly id: string; readonly pendingInvoices: readonly PendingInvoice[] },
): Promise<void> {
  const unanswered = sale.pendingInvoices.find((i) => i.lastSentAt !== null && !i.isAbandoned)
  if (unanswered !== undefined) throw new InvoiceStillPending(unanswered)
  if (sale.pendingInvoices.length > 0) await tx.withdrawInvoices(sale.id)
}

/** A venda pode ter NFC-e e NFS-e pendentes: uma volta para cada, e a que fecha. */
const MAX_ATTEMPTS = 3

export async function reverseResolvingInvoices<T>(
  deps: PendingInvoiceDeps,
  ctx: ExecutionContext,
  saleId: string,
  reverse: () => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await reverse()
    } catch (error) {
      if (!(error instanceof InvoiceStillPending)) throw error
      const verdict = await askProvider(deps, ctx, saleId, error.invoice.kind)
      if (verdict !== 'resolved') throw refusal(error.invoice, verdict)
      if (attempt === MAX_ATTEMPTS) throw refusal(error.invoice, 'processing')
    }
  }
}

async function askProvider(
  deps: PendingInvoiceDeps,
  ctx: ExecutionContext,
  saleId: string,
  kind: PendingInvoice['kind'],
): Promise<Verdict> {
  try {
    return kind === 'nfce'
      ? await settleNfce(deps, ctx, saleId)
      : await settleNfse(deps, ctx, saleId)
  } catch (error) {
    if (!(error instanceof ErroDeIntegracao)) throw error
    return 'unreachable'
  }
}

async function settleNfce(
  deps: PendingInvoiceDeps,
  ctx: ExecutionContext,
  saleId: string,
): Promise<Verdict> {
  const { requests, issuer } = deps.nfce
  const { companyId } = ctx

  /* Para de enviar ANTES de perguntar: um envio novo tornaria a resposta velha. */
  const withdrawn = await requests.withdraw(companyId, saleId)
  if (withdrawn === undefined || withdrawn.lastSentAt === null) return 'resolved'

  const found = await issuer.consult({ companyId, saleId })
  if (found?.status === 'processing') return 'processing'

  /* A recusa achada pode ser de um envio ANTERIOR, com o ultimo ainda chegando. */
  if (found === undefined || found.status === 'rejected') {
    const isClosed = await requests.closeNotSent(companyId, saleId, found?.rejection ?? NOT_SENT)
    return isClosed ? 'resolved' : 'sending'
  }

  const resultado = outcomeFound(found, withdrawn.lastSentAt)
  const saved = await requests.save({ companyId, saleId, resultado })
  if (saved.isNew) recordInvoiceOutcome(deps.usage, ctx, saved.resultado.status)
  return 'resolved'
}

async function settleNfse(
  deps: PendingInvoiceDeps,
  ctx: ExecutionContext,
  saleId: string,
): Promise<Verdict> {
  const { requests, issuer } = deps.nfse
  const { companyId } = ctx

  const withdrawn = await requests.withdraw(companyId, saleId)
  if (withdrawn === undefined || withdrawn.lastSentAt === null) return 'resolved'

  const found = await issuer.consult({ companyId, saleId })
  if (found?.status === 'processing') return 'processing'
  if (found === undefined || found.status === 'rejected') {
    const isClosed = await requests.closeNotSent(companyId, saleId, found?.rejection ?? NOT_SENT)
    return isClosed ? 'resolved' : 'sending'
  }

  const hasChanged = await requests.record(companyId, saleId, found, ctx.now)
  if (hasChanged) recordInvoiceOutcome(deps.usage, ctx, found.status)
  return 'resolved'
}

const NAMES: Record<PendingInvoice['kind'], string> = { nfce: 'NFC-e', nfse: 'NFS-e' }

function refusal(invoice: PendingInvoice, verdict: Exclude<Verdict, 'resolved'>): AppError {
  const name = NAMES[invoice.kind]
  switch (verdict) {
    case 'sending':
      return AppError.conflict(
        `A ${name} desta venda acabou de ser enviada, e ainda não dá para saber se ela saiu. ` +
          'Espere 2 minutos e tente de novo. Nada foi estornado.',
      )
    case 'processing':
      return AppError.conflict(
        `A ${name} desta venda está em processamento na SEFAZ. Tente de novo em alguns minutos: ` +
          'se ela for autorizada, cancele a nota primeiro. Nada foi estornado.',
      )
    case 'unreachable':
      return AppError.conflict(
        `A ${name} desta venda foi enviada, e o emissor de notas não está respondendo para dizer ` +
          'se ela saiu. Paramos os envios dela. Tente de novo mais tarde; se ele não voltar, o ' +
          `estorno é liberado ${releaseMoment(invoice)}. Nada foi estornado.`,
      )
  }
}

function releaseMoment({ lastSentAt }: PendingInvoice): string {
  if (lastSentAt === null) return 'em 24 horas'
  const release = new Date(Date.parse(lastSentAt) + ESPERA_MAXIMA_DO_PROVEDOR_MS)
  const part = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', ...options }).format(release)
  return `em ${part({ day: '2-digit', month: '2-digit' })} às ${part({ hour: '2-digit', minute: '2-digit' })}`
}
