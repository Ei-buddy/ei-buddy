import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import type { CompanyId } from '../context.js'
import type { AttachmentOutput, AttachmentRepository, NewAttachment } from '../ports/attachments.js'
import type { FileStore } from '../ports/file-store.js'

/**
 * `FileStore` em memoria — DEC-030.
 *
 * Guarda por `${companyId}/${key}`: a mesma composicao de chave do adapter
 * real, para um teste que confundisse empresa no `read` reprovar aqui tambem.
 */
export class InMemoryFileStore implements FileStore {
  private readonly arquivos = new Map<string, Buffer>()

  async save(
    companyId: CompanyId,
    bytes: Buffer,
    _meta: { readonly contentType: string },
  ): Promise<{ readonly key: string; readonly byteSize: number }> {
    const key = randomUUID()
    this.arquivos.set(`${companyId}/${key}`, bytes)
    return { key, byteSize: bytes.byteLength }
  }

  async read(companyId: CompanyId, key: string): Promise<Readable | undefined> {
    const bytes = this.arquivos.get(`${companyId}/${key}`)
    return bytes === undefined ? undefined : Readable.from(bytes)
  }
}

type AnexoGuardado = AttachmentOutput

export class InMemoryAttachmentRepository implements AttachmentRepository {
  private readonly anexos: AnexoGuardado[] = []

  async save(novo: NewAttachment): Promise<AttachmentOutput> {
    const guardado: AnexoGuardado = {
      id: randomUUID(),
      companyId: novo.companyId,
      storagePath: novo.storagePath,
      contentType: novo.contentType,
      byteSize: novo.byteSize,
      entityType: novo.entityType,
      entityId: novo.entityId,
      createdAt: novo.createdAt.toISOString(),
    }
    this.anexos.push(guardado)
    return guardado
  }

  async findById(companyId: CompanyId, id: string): Promise<AttachmentOutput | undefined> {
    return this.anexos.find((a) => a.companyId === companyId && a.id === id)
  }

  async findByEntity(
    companyId: CompanyId,
    entityType: AttachmentOutput['entityType'],
    entityId: string,
  ): Promise<AttachmentOutput | undefined> {
    return [...this.anexos]
      .filter(
        (a) => a.companyId === companyId && a.entityType === entityType && a.entityId === entityId,
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
  }

  async findByIdForPlatformAdmin(
    _requestedBy: string,
    id: string,
  ): Promise<AttachmentOutput | undefined> {
    /* O falso nao confere Super Admin: quem confere e `getAttachmentForPlatformAdmin`,
       e e isso que o teste do caso de uso prova — nao duplicar a checagem aqui. */
    return this.anexos.find((a) => a.id === id)
  }
}
