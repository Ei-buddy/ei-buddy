import {
  attachmentRefSchema,
  newAttachmentInputSchema,
  type AttachmentEntityType,
} from '@na-regua/contracts'
import { AppError, getAttachment, saveAttachment, type AttachmentDeps } from '@na-regua/core'
import type { FastifyInstance } from 'fastify'
import { requireContext } from '../plugins/execution-context.js'
import { LIMITE_DE_ESCRITA } from '../plugins/rate-limit.js'
import { validate } from '../plugins/validate.js'

/**
 * Anexo generico — DEC-030.
 *
 * Uma rota so, reaproveitada por foto de produto e anexo de chamado (e, mais
 * adiante, pela exportacao). `GET /admin/anexos/:id` — o caminho do Super
 * Admin — mora em `routes/admin.ts`, perto das demais rotas de plataforma.
 */

export type AnexosDeps = AttachmentDeps

/** Allow-list por entidade: produto so imagem, chamado tambem aceita PDF. */
const TIPOS_ACEITOS: Record<AttachmentEntityType, ReadonlySet<string>> = {
  product: new Set(['image/jpeg', 'image/png', 'image/webp']),
  ticket: new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']),
}

export function registerAnexosRoutes(app: FastifyInstance, deps: AnexosDeps): void {
  app.post('/anexos', { config: { rateLimit: LIMITE_DE_ESCRITA } }, async (request, reply) => {
    const ctx = requireContext(request)

    let entityType: unknown
    let entityId: unknown
    let arquivo: { contentType: string; bytes: Buffer } | undefined

    for await (const part of request.parts()) {
      if (part.type === 'file') {
        if (arquivo !== undefined) {
          throw AppError.validation('Envie um arquivo por vez.', [
            { path: 'file', message: 'So um arquivo por pedido.' },
          ])
        }
        arquivo = { contentType: part.mimetype, bytes: await part.toBuffer() }
      } else if (part.fieldname === 'entityType') {
        entityType = part.value
      } else if (part.fieldname === 'entityId') {
        entityId = part.value
      }
    }

    if (arquivo === undefined) {
      throw AppError.validation('Envie um arquivo.', [
        { path: 'file', message: 'Arquivo obrigatorio.' },
      ])
    }

    const input = validate(newAttachmentInputSchema, { entityType, entityId })

    if (!TIPOS_ACEITOS[input.entityType].has(arquivo.contentType)) {
      throw AppError.validation('Tipo de arquivo nao aceito.', [
        { path: 'file', message: 'Envie uma imagem (ou PDF, se for anexo de chamado).' },
      ])
    }

    const anexo = await saveAttachment(deps, ctx, {
      entityType: input.entityType,
      entityId: input.entityId,
      contentType: arquivo.contentType,
      bytes: arquivo.bytes,
    })

    return reply.code(201).send(
      attachmentRefSchema.parse({
        id: anexo.id,
        contentType: anexo.contentType,
        byteSize: anexo.byteSize,
      }),
    )
  })

  /**
   * `inline`, e nao `attachment`: a foto do produto precisa renderizar DENTRO
   * da tela, nao baixar. Quem precisa de download (o anexo do chamado) pede
   * pelo nome do content-type no cliente — a rota nao distingue os dois usos.
   */
  app.get('/anexos/:id', async (request, reply) => {
    const ctx = requireContext(request)
    const { id } = request.params as { id: string }

    const { attachment, stream } = await getAttachment(deps, ctx, id)

    reply.header('Content-Disposition', `inline; filename="${attachment.id}"`)
    return reply.type(attachment.contentType).send(stream)
  })
}
