import { z } from 'zod'
import { idSchema } from '../common/primitives.js'

/**
 * Anexo generico — DEC-030.
 *
 * Uma rota so (`POST/GET /anexos`) serve as tres funcionalidades que a DEC-030
 * destravou: foto de produto, anexo de chamado e (mais adiante) o pacote de
 * "Exportar meus dados". `entityType` e quem elas usam para dizer a que a
 * entidade se refere.
 */
export const ATTACHMENT_ENTITY_TYPES = ['product', 'ticket'] as const

export const attachmentEntityTypeSchema = z.enum(ATTACHMENT_ENTITY_TYPES, {
  error: 'Tipo de entidade invalido para anexo.',
})

export type AttachmentEntityType = z.infer<typeof attachmentEntityTypeSchema>

/** Os campos de texto do `multipart/form-data` de `POST /anexos` — o arquivo vem a parte. */
export const newAttachmentInputSchema = z
  .object({
    entityType: attachmentEntityTypeSchema,
    entityId: idSchema,
  })
  .strict()

export type NewAttachmentInput = z.infer<typeof newAttachmentInputSchema>

/**
 * O que `POST /anexos` devolve — uma REFERENCIA, nao os metadados completos.
 *
 * So o suficiente para quem fez upload guardar e mandar de volta num proximo
 * pedido (ex.: `attachment` na resposta de um chamado). `companyId`,
 * `storagePath` e as demais colunas de `attachments` sao assunto do backend.
 */
export const attachmentRefSchema = z.object({
  id: idSchema,
  contentType: z.string(),
  byteSize: z.number().int().nonnegative(),
})

export type AttachmentRef = z.infer<typeof attachmentRefSchema>
