import type { ServiceInvoiceCheck } from '@na-regua/core'
import type { FastifyInstance } from 'fastify'
import { confereSegredo, pareceUuid, vendaDaReferencia } from '../gatilho-da-nfse.js'
import { reportRequestError } from '../plugins/error-reporting.js'

export type FocusWebhookDeps = {
  readonly chave: Buffer
  /** Enfileira a consulta avulsa no worker (`service-invoice-check`). */
  readonly consultarAgora: (check: ServiceInvoiceCheck) => Promise<void>
}

/**
 * Aviso da Focus sobre a NFS-e nacional — NR-245. Ver `gatilho-da-nfse.ts`.
 *
 * ## Os codigos importam
 *
 * A Focus reenvia em 1 min, 30 min, 1 h, 3 h e 24 h toda resposta fora de 2xx,
 * e depois desiste daquele aviso.
 *
 * | Caso                          | Resposta | Por que                                              |
 * | ----------------------------- | -------- | ---------------------------------------------------- |
 * | consulta enfileirada          | 202      | o trabalho e do worker                               |
 * | referencia que nao e nossa    | 200      | reenviar nao muda nada                               |
 * | segredo errado ou ausente     | 401      | 200 ensinaria a quem tenta que o corpo foi aceito    |
 * | fila fora do ar               | 503      | o reenvio da Focus e o nosso retry                   |
 * | sem chave de segredos         | 503      | sem chave nao ha como conferir; nada foi cadastrado  |
 *
 * Sem sessao e sem limitador, como os outros webhooks: quem chama e o provedor.
 * O banco nao e tocado aqui — a resposta sai antes de qualquer consulta, e quem
 * le a nota (com RLS, no escopo da empresa) e o worker.
 */
export function registerFocusWebhookRoutes(
  app: FastifyInstance,
  deps: FocusWebhookDeps | undefined,
): void {
  app.post<{ Params: { companyId: string } }>(
    '/webhooks/focus/nfsen/:companyId',
    async (request, reply) => {
      if (deps === undefined) {
        return reply.code(503).send({ error: 'Aviso da Focus indisponivel neste servidor.' })
      }

      const { companyId } = request.params
      if (!pareceUuid(companyId)) return reply.code(404).send({ error: 'Nao encontrado.' })

      if (!confereSegredo(deps.chave, companyId, request.headers.authorization)) {
        request.log.warn({ companyId }, 'aviso da Focus com segredo invalido')
        return reply.code(401).send({ error: 'Nao autorizado.' })
      }

      const corpo = request.body
      const ref =
        corpo !== null && typeof corpo === 'object'
          ? (corpo as Record<string, unknown>).ref
          : undefined
      const saleId = vendaDaReferencia(ref)
      if (saleId === undefined) {
        request.log.info({ companyId }, 'aviso da Focus sem referencia de NFS-e nossa — ignorado')
        return reply.code(200).send({ ignorado: true })
      }

      try {
        await deps.consultarAgora({ companyId, saleId, checks: 0, oneOff: true })
      } catch (erro) {
        request.log.error({ err: erro, companyId, saleId }, 'aviso da Focus nao enfileirado')
        reportRequestError(request, erro)
        return reply.code(503).send({ error: 'Tente de novo mais tarde.' })
      }

      request.log.info({ companyId, saleId }, 'aviso da Focus: consulta da NFS-e adiantada')
      return reply.code(202).send({ recebido: true })
    },
  )
}
