import type { ErrorContext } from '../error-reporter.ts'

/**
 * O QUE NAO PODE FALHAR EM SILENCIO — FR-008, FR-009.
 *
 * A lista unica de rotas, filas e ferramentas do Buddy em que uma falha
 * inesperada avisa o time na primeira vez. So entra o que GRAVA ou ENVIA: tela
 * que nao abre e ruim, e nao e dinheiro perdido.
 *
 * Quem cria uma rota, fila ou ferramenta dessas areas e lembrado pelos testes
 * `critical-operations.test.ts` da api e do worker.
 */

export type AlertArea = 'sale' | 'invoice' | 'charge'

export type CriticalOperation = {
  readonly area: AlertArea
  /** Completa a frase "Falha ao ...". */
  readonly action: string
}

const sale = (action: string): CriticalOperation => ({ area: 'sale', action })
const invoice = (action: string): CriticalOperation => ({ area: 'invoice', action })
const charge = (action: string): CriticalOperation => ({ area: 'charge', action })

export const CRITICAL_ROUTES: Readonly<Record<string, CriticalOperation>> = {
  'POST /sales': sale('registrar uma venda'),
  'POST /sales/:id/cancelar': sale('cancelar uma venda'),
  'POST /sales/:id/devolucao': sale('registrar uma devolução'),
  'POST /orcamentos/:id/converter': sale('transformar um orçamento em venda'),

  'POST /vendas/:id/nota': invoice('pedir a nota de uma venda'),
  'POST /vendas/:id/nota/cancelamento': invoice('cancelar uma nota'),
  'POST /vendas/notas/reconciliar': invoice('conferir as notas pendentes'),
  'POST /vendas/:id/nfse': invoice('pedir a nota de serviço de uma venda'),
  'POST /vendas/:id/nfse/cancelamento': invoice('cancelar uma nota de serviço'),
  'POST /webhooks/focus/nfsen/:companyId': invoice('receber o aviso da Focus sobre uma nota'),

  'POST /clientes/:id/cobrancas': charge('registrar uma cobrança ao cliente'),
  'POST /contas-a-receber/:id/baixas': charge('dar baixa em um recebimento'),
  'POST /baixas/:id/estorno': charge('estornar uma baixa'),
  'POST /assinatura': charge('contratar o plano de uma loja'),
  'DELETE /assinatura': charge('cancelar o plano de uma loja'),
  'POST /webhooks/asaas/lojas': charge('receber o aviso de pagamento de um cliente'),
  'POST /webhooks/asaas/plataforma': charge('receber o aviso de pagamento da mensalidade'),
}

export const CRITICAL_QUEUES: Readonly<Record<string, CriticalOperation>> = {
  'invoice-issue': invoice('emitir uma nota'),
  'invoice-resume': invoice('retomar as notas paradas'),
  'service-invoice-issue': invoice('emitir uma nota de serviço'),
  'service-invoice-check': invoice('consultar uma nota de serviço'),
  'whatsapp-send': charge('enviar uma mensagem de cobrança'),
  'charge-overdue': charge('cobrar os títulos vencidos'),
  'subscription-sweep': charge('conferir as mensalidades do dia'),
  'webhook-process': charge('processar um aviso de pagamento'),
}

export const CRITICAL_TOOLS: Readonly<Record<string, CriticalOperation>> = {
  create_sale: sale('registrar uma venda pelo Buddy'),
  cancel_sale: sale('cancelar uma venda pelo Buddy'),
  send_charge: charge('cobrar um cliente pelo Buddy'),
  settle_receivable: charge('dar baixa em um recebimento pelo Buddy'),
  /* So chega com este nome quando nao se sabe O QUE ela aceitou. Pode ser venda. */
  accept_proposal: sale('gravar o que a loja confirmou ao Buddy'),
}

/** `undefined` = falha comum: vai ao Sentry, e so avisa se for um erro novo. */
export function criticalOperationOf({
  route,
  method,
  queue,
  tool,
}: ErrorContext): CriticalOperation | undefined {
  if (tool !== undefined) return CRITICAL_TOOLS[tool]
  if (queue !== undefined) return CRITICAL_QUEUES[queue]
  return CRITICAL_ROUTES[`${method} ${route}`]
}
