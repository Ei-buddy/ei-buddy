import type { FileContentType, FileOutput } from '@na-regua/contracts'
import type { FileRepository, StoredFile } from '@na-regua/core'
import type { Sql } from 'postgres'
import { withTenant } from './tenant.js'

/**
 * O registro dos arquivos da loja — NR-285. O conteudo mora no `FileStorage`.
 */

export type LinhaDoArquivo = {
  id: string
  file_name: string
  content_type: string
  byte_size: number
}

export const paraArquivo = (l: LinhaDoArquivo): FileOutput => ({
  id: l.id,
  fileName: l.file_name,
  contentType: l.content_type as FileContentType,
  byteSize: l.byte_size,
})

export function createFileRepository(sql: Sql): FileRepository {
  return {
    create: async (f) => {
      const [linha] = await withTenant(
        sql,
        f.companyId,
        (tx) => tx<LinhaDoArquivo[]>`
          INSERT INTO attachments
            (id, company_id, purpose, file_name, content_type, byte_size, storage_path,
             created_by, created_at)
          VALUES (${f.id}, ${f.companyId}, ${f.purpose}, ${f.fileName}, ${f.contentType},
                  ${f.byteSize}, ${f.storagePath}, ${f.createdBy}, ${f.createdAt})
          RETURNING id, file_name, content_type, byte_size
        `,
      )
      return paraArquivo(linha!)
    },

    find: async (companyId, fileId) => {
      const [linha] = await withTenant(
        sql,
        companyId,
        (tx) => tx<(LinhaDoArquivo & { storage_path: string })[]>`
          SELECT id, file_name, content_type, byte_size, storage_path
            FROM attachments
           WHERE company_id = ${companyId} AND id = ${fileId}
        `,
      )
      return linha && ({ ...paraArquivo(linha), storagePath: linha.storage_path } as StoredFile)
    },

    usedBytes: async (companyId) => {
      const [linha] = await withTenant(
        sql,
        companyId,
        (tx) => tx<{ total: string }[]>`
          SELECT COALESCE(SUM(byte_size), 0) AS total
            FROM attachments WHERE company_id = ${companyId}
        `,
      )
      return Number(linha!.total)
    },

    /**
     * Uma citacao que chegue entre o `NOT EXISTS` e o `DELETE` esbarra na chave
     * estrangeira (`ON DELETE RESTRICT`), e nao apaga arquivo em uso.
     */
    removeUnused: async (companyId, before) => {
      const linhas = await withTenant(
        sql,
        companyId,
        (tx) => tx<{ storage_path: string }[]>`
          DELETE FROM attachments a
           WHERE a.company_id = ${companyId}
             AND a.created_at < ${before}
             AND NOT EXISTS (
               SELECT 1 FROM products p WHERE p.company_id = a.company_id AND p.photo_id = a.id
             )
             AND NOT EXISTS (
               SELECT 1 FROM ticket_messages m
                WHERE m.company_id = a.company_id AND m.attachment_id = a.id
             )
          RETURNING a.storage_path
        `,
      )
      return linhas.map((l) => l.storage_path)
    },
  }
}
