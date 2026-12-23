import { processMessage, type AgentRuntime, type IncomingMessage } from '@na-regua/agent'
import { agentMessageInputSchema, type AgentReply } from '@na-regua/contracts'
import { traced } from '@na-regua/observability/node'
import type { FastifyInstance } from 'fastify'
import { requireContext } from '../plugins/execution-context.js'
import { recordBuddyReply } from '../plugins/performance.js'
import { LIMITE_DE_ESCRITA } from '../plugins/rate-limit.js'
import { validate } from '../plugins/validate.js'
import type { RotulosDoOperador } from '../rotulos-do-operador.js'

/**
 * Canal HTTP do assistente — NR-060, NR-254.
 *
 * E o canal `app`: a tela de assistente da web chama esta rota pelo BFF, com a
 * sessao do lojista. A mesma `processMessage` do webhook do WhatsApp. O
 * contexto (loja, papel, assinatura) vem da sessao autenticada, nunca de
 * `companyId` no body (schema strict so aceita `text` e `image`). Sem
 * `OPENAI_API_KEY` a rota responde 503 `UNAVAILABLE` e o processo segue.
 */

export type AgentRouteDeps = {
  readonly runtime: AgentRuntime
  readonly rotulosDoOperador?: (ids: {
    readonly userId: string
    readonly companyId: string
  }) => Promise<RotulosDoOperador>
}

const MENSAGEM_ASSISTENTE_DESLIGADO =
  'Assistente indisponível: o modelo não está configurado nesta instalação.'

export function registerAgentRoutes(
  app: FastifyInstance,
  deps: AgentRouteDeps | null,
  motivo?: string,
): void {
  /*
   * Sem runtime configurado, a rota recusa e o resto da api continua servindo
   * — mesmo desfecho da emissao fiscal sem `SECRETS_KEY`. O caminho fica
   * registrado de proposito: 503 com motivo e uma resposta, e 404 seria a tela
   * concluindo que o assistente nunca existiu.
   */
  if (deps === null) {
    app.post(
      '/agent/messages',
      { config: { rateLimit: LIMITE_DE_ESCRITA } },
      async (_request, reply) =>
        reply.code(503).send({
          error: {
            code: 'UNAVAILABLE',
            message: motivo ?? MENSAGEM_ASSISTENTE_DESLIGADO,
          },
        }),
    )
    return
  }

  app.post(
    '/agent/messages',
    { config: { rateLimit: LIMITE_DE_ESCRITA } },
    async (request, reply) => {
      const ctx = requireContext(request)
      const input = validate(agentMessageInputSchema, request.body)
      const rotulos =
        deps.rotulosDoOperador === undefined
          ? {}
          : await deps.rotulosDoOperador({ userId: ctx.userId, companyId: ctx.companyId })

      const mensagem: IncomingMessage = {
        text: input.text ?? '',
        requestId: ctx.requestId,
        now: ctx.now,
        channel: 'app',
        ctx,
        ...rotulos,
        ...(input.image === undefined
          ? {}
          : {
              image: {
                mimeType: input.image.mimeType,
                bytes: Uint8Array.from(Buffer.from(input.image.dataBase64, 'base64')),
              },
            }),
      }

      const resposta: AgentReply = await traced(processMessage)(deps.runtime, mensagem)
      recordBuddyReply(resposta.kind, reply.elapsedTime)
      return reply.code(200).send(resposta)
    },
  )
}
