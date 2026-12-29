import type { AgentReply } from '@na-regua/contracts'
import {
  recordResponseTime,
  type PerformanceMonitor,
  type RequestTimer,
} from '@na-regua/observability/node'
import type { FastifyInstance, RouteHandlerMethod } from 'fastify'

/** O Docker e o vigia chamam sem parar: so ocupariam a cota e o Redis. */
const NOT_MEASURED = new Set(['/health', '/health/live'])

/**
 * Mede toda requisicao, da chegada ao fim da resposta — spec 014, NR-407.
 *
 * Antes das rotas, porque o `onRoute` so ve as que vem depois. E o handler que
 * roda dentro do traco, e nao os ganchos: o contexto precisa chegar inteiro ao
 * caso de uso, e o leitor do corpo o perderia no caminho.
 */
export function registerPerformance(app: FastifyInstance, monitor: PerformanceMonitor): void {
  app.addHook('onRequest', async (request) => {
    const route = request.routeOptions.url
    if (request.method === 'OPTIONS' || (route !== undefined && NOT_MEASURED.has(route))) return
    request.responseTimer = monitor.startRequest({
      route,
      method: request.method,
      requestId: request.id,
    })
  })
  app.addHook('onResponse', async (request, reply) => {
    request.responseTimer?.finish(reply.statusCode)
  })

  /* O Fastify registra o HEAD com o handler ja embrulhado do GET. */
  const wrapped = new WeakSet<RouteHandlerMethod>()
  app.addHook('onRoute', (route) => {
    const { handler } = route
    if (wrapped.has(handler)) return
    const timed: RouteHandlerMethod = function (request, reply) {
      const run = () => handler.call(this, request, reply)
      return request.responseTimer === undefined ? run() : request.responseTimer.run(run)
    }
    wrapped.add(timed)
    route.handler = timed
  })
}

const BUDDY_REPLIES: Partial<Record<AgentReply['kind'], string>> = {
  answer: 'answer',
  clarify: 'answer',
  unknown: 'answer',
  confirmation: 'proposal',
}

/**
 * Quanto a lojista esperou o Buddy — RNF-006. A rota nao serve para isto: a do
 * WhatsApp recebe tambem os avisos de entrega, que respondem na hora.
 */
export function recordBuddyReply(kind: AgentReply['kind'], durationMs: number): void {
  const name = BUDDY_REPLIES[kind]
  if (name !== undefined) recordResponseTime('buddy', name, durationMs)
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Ausente nas rotas de saude e nos testes que nao medem. */
    responseTimer?: RequestTimer
  }
}
