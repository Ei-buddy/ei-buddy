import type { ReportAgentFailure } from '@na-regua/agent'
import type { SendCustomerChargeDeps } from '@na-regua/core'
import type { ErrorContext, ErrorReporter } from '@na-regua/observability'
import { ReceivingAccountMissingError } from '@na-regua/payments'
import type { FastifyInstance, FastifyRequest } from 'fastify'

/**
 * Erro inesperado da api, a caminho do Sentry — spec 014, NR-401.
 *
 * O destino fica na instancia do Fastify, e nao em cada rota: a maioria dos
 * erros chega aqui pelo `error-handler`, e as poucas rotas que precisam
 * responder mesmo com a falha usam `reportRequestError` direto.
 *
 * Sem destino registrado nada acontece, que e o caso dos testes de rota.
 */
export function registerErrorReporting(app: FastifyInstance, reporter: ErrorReporter): void {
  app.decorate('errorReporter', reporter)
}

/** Falha que nao tem mais requisicao em volta, como o turno do WhatsApp. */
export function reportError(app: FastifyInstance, error: unknown, context: ErrorContext): void {
  app.errorReporter?.report(error, context)
}

export function reportRequestError(request: FastifyRequest, error: unknown): void {
  reportError(request.server, error, {
    /* A rota MODELO. `request.url` tem o id e o que foi digitado na busca. */
    route: request.routeOptions.url,
    method: request.method,
    requestId: request.id,
    companyId: request.principal?.companyId,
    /* Quem ainda nao escolheu a loja tem sessao, mas nao tem principal. */
    userId: request.principal?.userId ?? request.sessionClaims?.userId,
  })
}

/**
 * A queda do assistente vira resposta 200 com uma frase, entao nao passa pelo
 * `error-handler`: sem isto, chave recusada pela OpenAI para o Buddy de todas as
 * lojas e ninguem do time fica sabendo — NR-401.
 *
 * Com `tool`, foi uma ferramenta que quebrou, e e ela que diz o que nao gravou:
 * o alerta do time escolhe a operacao por esse nome — NR-405.
 */
export function agentFailureReporter(reporter: ErrorReporter): ReportAgentFailure {
  return (error, ctx, tool) => {
    const who = { requestId: ctx?.requestId, companyId: ctx?.companyId, userId: ctx?.userId }
    if (tool !== undefined) return reporter.report(error, { tool, ...who })
    const route = ctx?.channel === 'whatsapp' ? '/webhooks/whatsapp' : '/agent/messages'
    return reporter.report(error, { route, method: 'POST', ...who })
  }
}

/**
 * O link da cobranca que nao saiu — NR-439.
 *
 * A cobranca segue sem ele, entao nada sobe como erro. O log leva a loja e o
 * pedido, e nunca o cliente. Loja sem conta de recebimento e configuracao: fica no
 * log, e nao vira alerta para o time.
 */
export function paymentLinkFailureLog(
  reporter: ErrorReporter | undefined,
): NonNullable<SendCustomerChargeDeps['onPaymentLinkFailure']> {
  return ({ companyId, requestId }, cause) => {
    const reason = cause instanceof Error ? cause.message : 'causa desconhecida'
    console.error(
      `Cobranca sem link de pagamento companyId=${companyId} requestId=${requestId}: ${reason}`,
    )
    if (cause instanceof ReceivingAccountMissingError) return
    reporter?.report(cause, { tool: 'send_charge', companyId, requestId })
  }
}

declare module 'fastify' {
  interface FastifyInstance {
    errorReporter?: ErrorReporter
  }
}
