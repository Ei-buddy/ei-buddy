import type { FileOutput } from '@na-regua/contracts'
import type { CompanyId } from '../context.js'
import type { FileRepository, FileStorage, NewFile, StoredFile } from '../ports/files.js'

export class InMemoryFileStorage implements FileStorage {
  readonly conteudo = new Map<string, Uint8Array>()

  async put(path: string, bytes: Uint8Array): Promise<void> {
    this.conteudo.set(path, bytes)
  }

  async get(path: string): Promise<Uint8Array | undefined> {
    return this.conteudo.get(path)
  }

  async remove(path: string): Promise<void> {
    this.conteudo.delete(path)
  }
}

export class InMemoryFiles implements FileRepository {
  readonly registros: NewFile[] = []
  /** Os ids que algum produto ou mensagem cita. */
  readonly citados = new Set<string>()
  /** Liga para simular o banco recusando a gravacao. */
  falhar = false

  async create(file: NewFile): Promise<FileOutput> {
    if (this.falhar) throw new Error('banco indisponivel')
    this.registros.push(file)
    return paraSaida(file)
  }

  async find(companyId: CompanyId, fileId: string): Promise<StoredFile | undefined> {
    const f = this.registros.find((r) => r.companyId === companyId && r.id === fileId)
    return f && { ...paraSaida(f), storagePath: f.storagePath }
  }

  async usedBytes(companyId: CompanyId): Promise<number> {
    return this.registros
      .filter((r) => r.companyId === companyId)
      .reduce((soma, r) => soma + r.byteSize, 0)
  }

  async removeUnused(companyId: CompanyId, before: Date): Promise<readonly string[]> {
    const soltos = this.registros.filter(
      (r) => r.companyId === companyId && r.createdAt < before && !this.citados.has(r.id),
    )
    for (const s of soltos) this.registros.splice(this.registros.indexOf(s), 1)
    return soltos.map((s) => s.storagePath)
  }
}

const paraSaida = (f: NewFile): FileOutput => ({
  id: f.id,
  fileName: f.fileName,
  contentType: f.contentType,
  byteSize: f.byteSize,
})
