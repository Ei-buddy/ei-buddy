import type { FileContentType, FileOutput, FilePurpose } from '@na-regua/contracts'
import type { CompanyId, UserId } from '../context.js'

/**
 * Onde o CONTEUDO dos arquivos fica — NR-285, DEC-030.
 *
 * Separado do registro (`FileRepository`) porque o lugar muda com a hospedagem:
 * hoje o disco do servidor, amanha o que a DEC-030 decidir. O caminho e opaco e
 * relativo, entao trocar de lugar e copiar os arquivos, sem mexer no banco.
 *
 * Bytes inteiros, e nao fluxo: o maior arquivo aceito tem 5 MB.
 */
export type FileStorage = {
  put(path: string, bytes: Uint8Array): Promise<void>
  /** `undefined` quando o arquivo nao esta la. */
  get(path: string): Promise<Uint8Array | undefined>
  /** Apagar o que ja nao existe e sucesso: o estado pedido ja e o atual. */
  remove(path: string): Promise<void>
}

export type NewFile = {
  readonly id: string
  readonly companyId: CompanyId
  readonly purpose: FilePurpose
  readonly fileName: string
  readonly contentType: FileContentType
  readonly byteSize: number
  readonly storagePath: string
  readonly createdBy: UserId
  readonly createdAt: Date
}

export type StoredFile = FileOutput & { readonly storagePath: string }

export type FileRepository = {
  create(file: NewFile): Promise<FileOutput>

  /** `undefined` quando nao existe OU e de outra empresa. */
  find(companyId: CompanyId, fileId: string): Promise<StoredFile | undefined>

  /** Quanto a loja ja ocupa, em bytes. */
  usedBytes(companyId: CompanyId): Promise<number>

  /**
   * Apaga o registro dos arquivos que nada cita, enviados antes de `before`, e
   * devolve o caminho deles.
   *
   * Sobra arquivo solto toda vez que alguem troca a foto do produto, ou envia e
   * desiste. O prazo existe porque o arquivo sobe antes de ser citado.
   */
  removeUnused(companyId: CompanyId, before: Date): Promise<readonly string[]>
}
