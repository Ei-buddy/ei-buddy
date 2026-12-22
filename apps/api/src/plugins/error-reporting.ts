import type { ToolFailure } from '@na-regua/agent'
import type { ErrorContext, ErrorReporter } from '@na-regua/observability'
import type { FastifyInstance, FastifyRequest } from 'fastify'

/**
 * Erro inesperado da api, a caminho do Sentry — spec 014, NR-301.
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

/**
 * Ferramenta do Buddy que quebrou. A resposta e 200 e a dona le um pedido de
 * desculpas, entao ela nunca passa pelo `error-handler` — NR-305.
 */
export function reportToolFailure(
  app: FastifyInstance,
  { tool, error, execution }: ToolFailure,
): void {
  reportError(app, error, {
    tool,
    requestId: execution?.requestId,
    companyId: execution?.companyId,
    userId: execution?.userId,
  })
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

declare module 'fastify' {
  interface FastifyInstance {
    errorReporter?: ErrorReporter
  }
}
