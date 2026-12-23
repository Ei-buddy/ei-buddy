import type { UsageMoment, UsageRecorder } from '../ports/usage-events.js'

type InvoiceStatus = 'authorized' | 'rejected' | 'contingency' | 'processing' | 'cancelled'

/**
 * O desfecho da nota, NFC-e ou NFS-e — FR-029, NR-413.
 *
 * Quem chama garante que ela acabou de MUDAR para este estado. Em contingencia ela
 * ainda nao foi autorizada: conta quando a SEFAZ confirmar.
 */
export function recordInvoiceOutcome(
  usage: UsageRecorder | undefined,
  moment: UsageMoment,
  status: InvoiceStatus,
): void {
  if (status === 'authorized') usage?.record(moment, 'invoice_authorized')
  if (status === 'rejected') usage?.record(moment, 'invoice_rejected')
}
