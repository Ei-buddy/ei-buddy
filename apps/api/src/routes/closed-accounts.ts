import { closedAccountParamsSchema } from '@na-regua/contracts'
import {
  checkUsageEventDeletion,
  deleteUsageEvents,
  listClosedAccounts,
  type UsageEventDeletionDeps,
} from '@na-regua/core'
import type { FastifyInstance } from 'fastify'
import { validate } from '../plugins/validate.js'
import { sessaoOuFalha } from './admin.js'

/**
 * As contas encerradas, e a exclusao dos eventos de uso delas — FR-037, NR-416.
 *
 * A falha do PostHog volta com 200, dentro da conta: ela e o resultado gravado do
 * pedido, com quem pediu e quando, e nao um erro desta rota.
 */
export function registerClosedAccountRoutes(
  app: FastifyInstance,
  deps: UsageEventDeletionDeps,
): void {
  app.get('/admin/contas-encerradas', async (request, reply) => {
    const { userId } = sessaoOuFalha(request)
    return reply.code(200).send(await listClosedAccounts(deps, userId))
  })

  app.delete('/admin/empresas/:id/eventos-de-uso', async (request, reply) => {
    const { userId } = sessaoOuFalha(request)
    const { id } = validate(closedAccountParamsSchema, request.params)
    return reply.code(200).send(await deleteUsageEvents(deps, userId, id, new Date()))
  })

  app.post('/admin/empresas/:id/eventos-de-uso/conferencia', async (request, reply) => {
    const { userId } = sessaoOuFalha(request)
    const { id } = validate(closedAccountParamsSchema, request.params)
    return reply.code(200).send(await checkUsageEventDeletion(deps, userId, id))
  })
}
