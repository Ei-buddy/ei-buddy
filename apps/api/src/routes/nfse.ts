import { cancelSaleServiceInvoiceInputSchema } from '@na-regua/contracts'
import {
  cancelSaleServiceInvoice,
  type CancelServiceInvoiceDeps,
  getSaleServiceInvoice,
  type GetServiceInvoiceDeps,
  requestServiceInvoice,
  type RequestServiceInvoiceDeps,
} from '@na-regua/core'
import { traced } from '@na-regua/observability/node'
import type { FastifyInstance } from 'fastify'
import { requireContext } from '../plugins/execution-context.js'
import { LIMITE_DE_ESCRITA } from '../plugins/rate-limit.js'
import { validate } from '../plugins/validate.js'

/**
 * NFS-e nacional da venda — DEC-031, NR-241.
 *
 * Tres rotas, do mesmo jeito que a NFC-e: pedir, ver o estado e cancelar. A
 * diferenca e que a NFS-e fica "processando" por um tempo — a tela consulta
 * `GET` de novo, e a visita aproveita para perguntar ao provedor.
 */

export type NfseDeps = RequestServiceInvoiceDeps &
  GetServiceInvoiceDeps &
  CancelServiceInvoiceDeps & {
    /**
     * Garante o gatilho (webhook) da NFS-e da loja no ambiente em uso — NR-264.
     * Ausente quando a api nao fala com a Focus.
     */
    readonly garantirGatilho?: (companyId: string) => Promise<void>
  }

export function registerNfseRoutes(app: FastifyInstance, deps: NfseDeps): void {
  /**
   * Pede a NFS-e. `202`: o Ambiente Nacional ainda nao viu o pedido — a nota
   * volta "processando", e nao emitida.
   */
  app.post(
    '/vendas/:id/nfse',
    { config: { rateLimit: LIMITE_DE_ESCRITA } },
    async (request, reply) => {
      const ctx = requireContext(request)
      const { id } = request.params as { id: string }

      const r = await traced(requestServiceInvoice)(deps, ctx, { saleId: id })

      /* Sem esperar: o gatilho so ADIANTA a resposta, e a falha dele nao e
         problema de quem pediu a nota — o worker consulta de qualquer jeito. */
      void deps.garantirGatilho?.(ctx.companyId).catch((erro: unknown) => {
        request.log.warn(
          { err: erro, companyId: ctx.companyId },
          'gatilho da NFS-e nao foi cadastrado na Focus — a nota segue pela consulta do worker',
        )
      })

      return reply.code(202).send(r)
    },
  )

  /** O estado da NFS-e da venda. `null` quando ela nunca foi pedida. */
  app.get('/vendas/:id/nfse', async (request, reply) => {
    const ctx = requireContext(request)
    const { id } = request.params as { id: string }

    const r = await getSaleServiceInvoice(deps, ctx, { saleId: id })

    return reply.code(200).send({ serviceInvoice: r })
  })

  /** Cancela a NFS-e autorizada da venda. */
  app.post(
    '/vendas/:id/nfse/cancelamento',
    { config: { rateLimit: LIMITE_DE_ESCRITA } },
    async (request, reply) => {
      const ctx = requireContext(request)
      const { id } = request.params as { id: string }
      const input = validate(cancelSaleServiceInvoiceInputSchema, request.body)

      const r = await traced(cancelSaleServiceInvoice)(deps, ctx, {
        saleId: id,
        reason: input.reason,
      })

      return reply.code(200).send(r)
    },
  )
}
