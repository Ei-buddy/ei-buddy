import { auditQueryInputSchema } from '@na-regua/contracts'
import { listAuditActors, listAuditTrail, type ListAuditTrailDeps } from '@na-regua/core'
import type { FastifyInstance } from 'fastify'
import { requireContext } from '../plugins/execution-context.js'
import { validate } from '../plugins/validate.js'

/**
 * Consultar a trilha de auditoria — US-061.
 *
 * Exige empresa ativa: esta e a trilha da LOJA, para o dono. O Super Admin le a
 * trilha de uma loja entrando nela (a entrada fica registrada na propria
 * trilha), ou a de todas as lojas pela Plataforma — `/admin/auditoria`, NR-251,
 * DEC-033.
 *
 * Quem pode ler (so o dono) e decidido no caso de uso, nao aqui: o WhatsApp usa
 * os mesmos casos de uso, e uma regra de papel no handler HTTP deixaria o outro
 * canal sem ela.
 */

export type AuditoriaDeps = ListAuditTrailDeps

export function registerAuditoriaRoutes(app: FastifyInstance, deps: AuditoriaDeps): void {
  /**
   * Quem agiu na loja — a tela abre por esta lista, e nao pela trilha.
   *
   * Rota separada, e nao um `groupBy` na mesma: sao perguntas diferentes, e
   * juntar as duas num parametro faria a tela pedir a trilha inteira so para
   * descobrir quem sao as pessoas.
   */
  app.get('/auditoria/pessoas', async (request, reply) => {
    const ctx = requireContext(request)

    return reply.code(200).send(await listAuditActors(deps, ctx))
  })

  app.get('/auditoria', async (request, reply) => {
    const ctx = requireContext(request)

    const input = validate(auditQueryInputSchema, request.query ?? {})
    const trilha = await listAuditTrail(deps, ctx, input)

    return reply.code(200).send(trilha)
  })
}
