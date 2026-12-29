import {
  customerChargeDraftQuerySchema,
  recordCustomerChargeInputSchema,
} from '@na-regua/contracts'
import { prepareManualCharge, recordManualCharge, type ManualChargeDeps } from '@na-regua/core'
import { traced } from '@na-regua/observability/node'
import type { FastifyInstance } from 'fastify'
import { requireContext } from '../plugins/execution-context.js'
import { LIMITE_DE_ESCRITA } from '../plugins/rate-limit.js'
import { validate } from '../plugins/validate.js'

/**
 * Cobrar o cliente pelo WhatsApp da loja — US-033, RF-068 a RF-070.
 *
 * Duas rotas porque sao dois momentos: a primeira mostra a mensagem, a segunda
 * registra que a conversa foi aberta com ela. Ler nao pode marcar "cobrado".
 */
export function registerCobrancasRoutes(app: FastifyInstance, deps: ManualChargeDeps): void {
  app.get('/clientes/:id/cobranca', async (request, reply) => {
    const ctx = requireContext(request)
    const { id } = request.params as { id: string }
    const { titulo } = validate(customerChargeDraftQuerySchema, request.query ?? {})

    return reply
      .code(200)
      .send(await traced(prepareManualCharge)(deps, ctx, id, { receivableId: titulo }))
  })

  app.post(
    '/clientes/:id/cobrancas',
    { config: { rateLimit: LIMITE_DE_ESCRITA } },
    async (request, reply) => {
      const ctx = requireContext(request)
      const { id } = request.params as { id: string }
      const input = validate(recordCustomerChargeInputSchema, request.body)

      return reply.code(201).send(await traced(recordManualCharge)(deps, ctx, id, input))
    },
  )
}
