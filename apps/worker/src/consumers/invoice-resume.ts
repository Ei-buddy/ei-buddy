import { resumePendingInvoices } from '@na-regua/core'
import type { ConsumerDeps, ResultadoDoJob } from './types.js'

/**
 * Retoma as NFC-e pedidas que ficaram sem resposta — TRI-039.
 *
 * Payload irrelevante: o gatilho e o agendamento, e a pendencia mora no banco. O
 * provedor fora do ar nao faz este job falhar: quem avisou foi o job da nota, na
 * quinta tentativa, e repetir o aviso a cada dois minutos ensinaria a ignora-lo.
 *
 * Falha, e avisa o time, quando aparece autorizada a nota de uma venda ja
 * estornada: so acontece depois de 24 horas sem resposta, e pede alguem.
 */
export async function consumeInvoiceResume(deps: ConsumerDeps): Promise<ResultadoDoJob> {
  if (deps.pendingInvoices === undefined) {
    return { outcome: 'skipped', detalhes: { motivo: 'sem banco de onde ler as notas paradas' } }
  }

  const { sales, listCompanies } = deps.pendingInvoices
  let resolved = 0
  let stillPending = 0
  const authorizedAfterReversal: string[] = []

  for (const companyId of await listCompanies()) {
    const store = await resumePendingInvoices(
      {
        requests: deps.invoiceRequests,
        invoices: deps.invoices,
        now: deps.now,
        usage: deps.usage,
        sales,
      },
      companyId,
    )
    resolved += store.resolved
    stillPending += store.stillPending
    authorizedAfterReversal.push(...store.authorizedAfterReversal)
  }

  if (authorizedAfterReversal.length > 0) {
    throw new Error(
      'NFC-e autorizada em venda ja estornada. Avise a loja para falar com o contador. ' +
        `Vendas: ${authorizedAfterReversal.join(', ')}`,
    )
  }
  return { outcome: 'resumed', detalhes: { resolved, stillPending } }
}
