import type { Readable } from 'node:stream'
import { AppError } from '../app-error.js'
import type { ExecutionContext, UserId } from '../context.js'
import type { AttachmentOutput, AttachmentRepository } from '../ports/attachments.js'
import type { FileStore } from '../ports/file-store.js'
import type { PlatformAdminAccess } from '../ports/platform-admin.js'

/**
 * Anexo generico — DEC-030.
 *
 * Orquestra os dois adapters (`FileStore` para os bytes, `AttachmentRepository`
 * para os metadados) atras de uma unica rota, reaproveitada por produto,
 * chamado e exportacao. Nenhum dos dois decide sozinho: o caso de uso e quem
 * garante que o metadado so existe se os bytes foram gravados.
 */
export type AttachmentDeps = {
  readonly attachments: AttachmentRepository
  readonly files: FileStore
}

export type NewAttachmentContent = {
  readonly entityType: AttachmentOutput['entityType']
  readonly entityId: string
  readonly contentType: string
  readonly bytes: Buffer
}

/**
 * Grava o arquivo e devolve a referencia.
 *
 * Sem conferir se `entityId` pertence mesmo a `ctx.companyId`: o anexo nasce
 * sob a empresa de quem chamou, e toda leitura (`findById`/`findByEntity`)
 * fica escopada pela MESMA empresa via RLS. Um `entityId` que nao e dela
 * vira anexo orfao dentro do proprio tenant — nunca visivel para outra loja.
 */
export async function saveAttachment(
  deps: AttachmentDeps,
  ctx: ExecutionContext,
  input: NewAttachmentContent,
): Promise<AttachmentOutput> {
  const { key, byteSize } = await deps.files.save(ctx.companyId, input.bytes, {
    contentType: input.contentType,
  })

  return deps.attachments.save({
    companyId: ctx.companyId,
    storagePath: key,
    contentType: input.contentType,
    byteSize,
    entityType: input.entityType,
    entityId: input.entityId,
    createdAt: ctx.now,
  })
}

export type AttachmentContent = {
  readonly attachment: AttachmentOutput
  readonly stream: Readable
}

/** 404 cobre "nao existe" E "e de outra empresa" — mesmo criterio das demais fichas. */
export async function getAttachment(
  deps: AttachmentDeps,
  ctx: ExecutionContext,
  attachmentId: string,
): Promise<AttachmentContent> {
  const attachment = await deps.attachments.findById(ctx.companyId, attachmentId)
  if (attachment === undefined) throw AppError.notFound('Anexo não encontrado.')

  const stream = await deps.files.read(ctx.companyId, attachment.storagePath)
  if (stream === undefined) throw AppError.notFound('Anexo não encontrado.')

  return { attachment, stream }
}

export type PlatformAttachmentDeps = AttachmentDeps & {
  readonly access: Pick<PlatformAdminAccess, 'isPlatformAdmin'>
}

/**
 * O mesmo anexo, para o inbox de chamados da plataforma — DEC-030.
 *
 * Conferido aqui E no banco (`platform_attachment_find`, migration 0064): aqui
 * para a resposta ser um 403 claro, la para que nenhum caminho novo atravesse
 * empresas sem a checagem — mesmo criterio de `platform-inbox.ts`.
 */
export async function getAttachmentForPlatformAdmin(
  deps: PlatformAttachmentDeps,
  requestedBy: UserId,
  attachmentId: string,
): Promise<AttachmentContent> {
  if (!(await deps.access.isPlatformAdmin(requestedBy))) {
    throw AppError.forbidden('Esta conta nao tem acesso de Super Admin.')
  }

  const attachment = await deps.attachments.findByIdForPlatformAdmin(requestedBy, attachmentId)
  if (attachment === undefined) throw AppError.notFound('Anexo não encontrado.')

  /* `attachment.companyId`, e nao `requestedBy`: o `FileStore` escopa pela
     empresa DONA do arquivo, que nao e a do Super Admin (ele nao tem uma). */
  const stream = await deps.files.read(attachment.companyId, attachment.storagePath)
  if (stream === undefined) throw AppError.notFound('Anexo não encontrado.')

  return { attachment, stream }
}
