import { anonymousUsageEventInputSchema, usageEventBatchInputSchema } from '@na-regua/contracts'
import { recordAnonymousUsageEvent, recordUsageEvents, type UsageEventsDeps } from '@na-regua/core'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { requireContext } from '../plugins/execution-context.js'
import { validate } from '../plugins/validate.js'

/** O dobro do maior lote que o contrato aceita. */
const BODY_LIMIT_BYTES = 8 * 1024

/**
 * Por PESSOA, e nao por endereco: o site chega por um servidor so, e uma loja
 * inteira pode dividir a mesma internet. Um lote a cada dois segundos sobra para
 * quem usa e segura quem tenta gastar a cota do mes.
 */
const LIMIT_PER_PERSON = {
  max: 30,
  timeWindow: '1 minute',
  keyGenerator: (request: FastifyRequest) => request.principal?.userId ?? request.ip,
}

/** Antes do login nao ha pessoa: vale o endereco — FR-031. */
const LIMIT_PER_ADDRESS = { max: 10, timeWindow: '1 minute' }

/**
 * Os eventos de uso do site e do app — spec 014, FR-026, NR-412.
 *
 * Loja e pessoa sao sempre as da sessao. Responde 202 e nunca espera o PostHog:
 * quem chama nao sabe se ele esta fora, desligado ou se a loja pediu para nao ser
 * medida, e nao precisa saber.
 */
export function registerUsageEventRoutes(app: FastifyInstance, deps: UsageEventsDeps): void {
  app.post(
    '/usage-events',
    { bodyLimit: BODY_LIMIT_BYTES, config: { rateLimit: LIMIT_PER_PERSON } },
    async (request, reply) => {
      const ctx = requireContext(request)
      const input = validate(usageEventBatchInputSchema, request.body)
      return reply.code(202).send(await recordUsageEvents(deps, ctx, input))
    },
  )

  /** Publica, e so para o cadastro iniciado. Uma sessao que venha junto e ignorada. */
  app.post(
    '/usage-events/anonymous',
    { bodyLimit: BODY_LIMIT_BYTES, config: { rateLimit: LIMIT_PER_ADDRESS } },
    async (request, reply) => {
      const input = validate(anonymousUsageEventInputSchema, request.body)
      recordAnonymousUsageEvent(deps, input, new Date())
      return reply.code(202).send()
    },
  )
}
