import type { AttachmentEntityType } from '@na-regua/contracts'
import type { CompanyId } from '../context.js'

export type { AttachmentEntityType } from '@na-regua/contracts'

/**
 * Metadados de um arquivo guardado — DEC-030.
 *
 * So o CAMINHO fica aqui (`storagePath`, a chave que o `FileStore` devolveu),
 * nunca os bytes. `entityType`/`entityId` sao o alvo generico que as tres
 * funcionalidades (exportacao, foto de produto, anexo de chamado) usam para
 * reaproveitar a mesma tabela em vez de uma coluna de arquivo em cada uma.
 *
 * `entityType` vem de `@na-regua/contracts`: e o mesmo enum que valida o
 * `multipart/form-data` de `POST /anexos` — um so lugar decide os valores
 * aceitos.
 */

export type NewAttachment = {
  readonly companyId: CompanyId
  readonly storagePath: string
  readonly contentType: string
  readonly byteSize: number
  readonly entityType: AttachmentEntityType
  readonly entityId: string
  readonly createdAt: Date
}

export type AttachmentOutput = {
  readonly id: string
  readonly companyId: CompanyId
  readonly storagePath: string
  readonly contentType: string
  readonly byteSize: number
  readonly entityType: AttachmentEntityType
  readonly entityId: string
  readonly createdAt: string
}

export type AttachmentRepository = {
  save(novo: NewAttachment): Promise<AttachmentOutput>

  /** `undefined` cobre tanto "nao existe" quanto "e de outra empresa" — mesmo 404 das demais fichas. */
  findById(companyId: CompanyId, id: string): Promise<AttachmentOutput | undefined>

  /** O anexo atual de uma entidade (ex.: a foto vigente de um produto). */
  findByEntity(
    companyId: CompanyId,
    entityType: AttachmentEntityType,
    entityId: string,
  ): Promise<AttachmentOutput | undefined>

  /**
   * So para o caminho do Super Admin — sem filtro de empresa.
   *
   * Atravessa `platform_attachment_find` (migration 0064): a checagem de que
   * quem pede E Super Admin acontece DENTRO do banco, nunca aqui. O papel da
   * aplicacao continua sem enxergar outra loja por conta propria.
   */
  findByIdForPlatformAdmin(requestedBy: string, id: string): Promise<AttachmentOutput | undefined>
}
