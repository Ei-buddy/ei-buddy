import type { AttachmentEntityType, AttachmentOutput, AttachmentRepository } from '@na-regua/core'
import type { Sql } from 'postgres'
import { withTenant } from './tenant.js'

/**
 * Metadados de arquivo no banco — DEC-030.
 *
 * `attachments` nasceu na migration 0007, sem repositorio: a tabela e
 * "Plataforma" no schema (nao um dominio como cadastro ou vendas), por isso
 * mora num arquivo proprio e nao em `registration-repositories.ts` — mesma
 * logica de `audit-repository.ts`.
 *
 * So metadados aqui. Os BYTES vivem no `FileStore` (`apps/api`); esta tabela
 * guarda so o `storage_path` que o `FileStore.save` devolveu.
 */

type LinhaAnexo = {
  id: string
  company_id: string
  storage_path: string
  content_type: string
  byte_size: number
  entity_type: string
  entity_id: string
  created_at: Date
}

const paraAnexo = (l: LinhaAnexo): AttachmentOutput => ({
  id: l.id,
  companyId: l.company_id,
  storagePath: l.storage_path,
  contentType: l.content_type,
  byteSize: l.byte_size,
  entityType: l.entity_type as AttachmentEntityType,
  entityId: l.entity_id,
  createdAt: l.created_at.toISOString(),
})

export function createAttachmentRepository(sql: Sql): AttachmentRepository {
  return {
    save: async (novo) => {
      const [linha] = await withTenant(
        sql,
        novo.companyId,
        (tx) => tx<LinhaAnexo[]>`
          INSERT INTO attachments
            (company_id, storage_path, content_type, byte_size, entity_type, entity_id, created_at)
          VALUES (${novo.companyId}, ${novo.storagePath}, ${novo.contentType}, ${novo.byteSize},
                  ${novo.entityType}, ${novo.entityId}, ${novo.createdAt})
          RETURNING id, company_id, storage_path, content_type, byte_size, entity_type, entity_id, created_at
        `,
      )

      if (linha === undefined) {
        throw new Error('O anexo nao foi gravado.')
      }

      return paraAnexo(linha)
    },

    /* Sem filtro de empresa no WHERE: `withTenant` define `app.company_id`, e a
       politica `tenant_isolation` (0001) faz o resto — repetir o filtro aqui
       daria a impressao de que e ele quem protege. */
    findById: async (companyId, id) => {
      const [linha] = await withTenant(
        sql,
        companyId,
        (tx) => tx<LinhaAnexo[]>`
          SELECT id, company_id, storage_path, content_type, byte_size, entity_type, entity_id, created_at
            FROM attachments
           WHERE id = ${id}
             AND deleted_at IS NULL
        `,
      )
      return linha === undefined ? undefined : paraAnexo(linha)
    },

    findByEntity: async (companyId, entityType, entityId) => {
      const [linha] = await withTenant(
        sql,
        companyId,
        (tx) => tx<LinhaAnexo[]>`
          SELECT id, company_id, storage_path, content_type, byte_size, entity_type, entity_id, created_at
            FROM attachments
           WHERE entity_type = ${entityType}
             AND entity_id = ${entityId}
             AND deleted_at IS NULL
           ORDER BY created_at DESC, id DESC
           LIMIT 1
        `,
      )
      return linha === undefined ? undefined : paraAnexo(linha)
    },

    /* Atravessa `platform_attachment_find` (migration 0064): a funcao confere
       Super Admin DENTRO do banco antes de atravessar empresas. Chamada direta
       em `sql`, sem `withTenant` nem `withPlatformScope` — a mesma convencao
       de `support-inbox-repository.ts` para as funcoes `platform_support_*`. */
    findByIdForPlatformAdmin: async (requestedBy, id) => {
      const [linha] = await sql<LinhaAnexo[]>`
        SELECT * FROM platform_attachment_find(${requestedBy}, ${id})
      `
      return linha === undefined ? undefined : paraAnexo(linha)
    },
  }
}
