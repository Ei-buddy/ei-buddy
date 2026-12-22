import { randomUUID } from 'node:crypto'
import postgres, { type Sql } from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createAttachmentRepository } from './attachments-repository.js'
import { migrate } from './migrate.js'
import { cnpjDeTeste, conectarComoAplicacao, type ConexaoDeAplicacao } from './test-support.js'
import { withTenant } from './tenant.js'

/**
 * Metadados de arquivo no banco — DEC-030. O que so o banco garante: a loja B
 * nao le o anexo da loja A por `findById` nem por `findByEntity`, e so Super
 * Admin atravessa empresas (e so por `platform_attachment_find`, migration
 * 0064).
 */

const DATABASE_URL = process.env.DATABASE_URL
const MIGRATION_URL = process.env.DATABASE_MIGRATION_URL ?? DATABASE_URL

const agora = new Date('2026-12-22T12:00:00.000Z')

describe.skipIf(!DATABASE_URL)('repositorio de attachments — DEC-030', () => {
  let admin: Sql
  let sql: Sql
  let aplicacao: ConexaoDeAplicacao
  let empresaA: string
  let empresaB: string
  let superAdmin: string
  let repo: ReturnType<typeof createAttachmentRepository>

  async function criarEmpresa(id: string, cnpj: string, nome: string): Promise<void> {
    await withTenant(
      sql,
      id,
      (tx) => tx`
        INSERT INTO companies (id, legal_name, cnpj, email, phone)
        VALUES (${id}, ${nome}, ${cnpj}, ${`c@${cnpj}.local`}, '41999990000')
      `,
    )
  }

  beforeAll(async () => {
    admin = postgres(MIGRATION_URL!, { max: 1, onnotice: () => undefined })
    const r = await migrate(MIGRATION_URL!)
    expect([...r.aplicadas, ...r.jaEstavam]).toContain('0064_anexo_da_plataforma')

    aplicacao = await conectarComoAplicacao(admin, MIGRATION_URL!)
    sql = aplicacao.sql
    repo = createAttachmentRepository(sql)

    empresaA = randomUUID()
    empresaB = randomUUID()
    await criarEmpresa(empresaA, cnpjDeTeste('1'), 'Loja Anexo A')
    await criarEmpresa(empresaB, cnpjDeTeste('2'), 'Loja Anexo B')

    const [u] = await admin<{ id: string }[]>`
      INSERT INTO users (name, email) VALUES ('Super Admin Anexo', ${`sa-${randomUUID()}@local`})
      RETURNING id
    `
    superAdmin = u!.id
    await admin`INSERT INTO platform_admins (user_id, granted_by) VALUES (${superAdmin}, ${superAdmin})`
  }, 60_000)

  afterAll(async () => {
    await aplicacao?.encerrar()
    await admin?.end({ timeout: 5 })
  })

  it('grava e le de volta pelo id, na mesma empresa', async () => {
    const produtoId = randomUUID()
    const gravado = await repo.save({
      companyId: empresaA,
      storagePath: `${empresaA}/${randomUUID()}.jpg`,
      contentType: 'image/jpeg',
      byteSize: 1234,
      entityType: 'product',
      entityId: produtoId,
      createdAt: agora,
    })

    const achado = await repo.findById(empresaA, gravado.id)
    expect(achado).toEqual(gravado)
    expect(achado?.entityType).toBe('product')
    expect(achado?.entityId).toBe(produtoId)
  })

  it('findByEntity acha o anexo vigente da entidade', async () => {
    const ticketId = randomUUID()
    const primeiro = await repo.save({
      companyId: empresaA,
      storagePath: `${empresaA}/${randomUUID()}.pdf`,
      contentType: 'application/pdf',
      byteSize: 10,
      entityType: 'ticket',
      entityId: ticketId,
      createdAt: new Date(agora.getTime() - 1000),
    })
    const segundo = await repo.save({
      companyId: empresaA,
      storagePath: `${empresaA}/${randomUUID()}.pdf`,
      contentType: 'application/pdf',
      byteSize: 20,
      entityType: 'ticket',
      entityId: ticketId,
      createdAt: agora,
    })

    const vigente = await repo.findByEntity(empresaA, 'ticket', ticketId)
    expect(vigente?.id).toBe(segundo.id)
    expect(vigente?.id).not.toBe(primeiro.id)
  })

  it('loja B nao enxerga o anexo da loja A, nem por findById nem por findByEntity', async () => {
    const entityId = randomUUID()
    const daLojaA = await repo.save({
      companyId: empresaA,
      storagePath: `${empresaA}/${randomUUID()}.png`,
      contentType: 'image/png',
      byteSize: 1,
      entityType: 'product',
      entityId,
      createdAt: agora,
    })

    expect(await repo.findById(empresaB, daLojaA.id)).toBeUndefined()
    expect(await repo.findByEntity(empresaB, 'product', entityId)).toBeUndefined()
  })

  it('id inexistente: undefined, sem erro', async () => {
    expect(await repo.findById(empresaA, randomUUID())).toBeUndefined()
  })

  it('Super Admin le o anexo de qualquer loja por findByIdForPlatformAdmin; usuario comum nao', async () => {
    const daLojaB = await repo.save({
      companyId: empresaB,
      storagePath: `${empresaB}/${randomUUID()}.jpg`,
      contentType: 'image/jpeg',
      byteSize: 1,
      entityType: 'ticket',
      entityId: randomUUID(),
      createdAt: agora,
    })

    const achado = await repo.findByIdForPlatformAdmin(superAdmin, daLojaB.id)
    expect(achado).toEqual(daLojaB)

    const [comum] = await admin<{ id: string }[]>`
      INSERT INTO users (name, email) VALUES ('Sem Super Admin', ${`co-${randomUUID()}@local`})
      RETURNING id
    `
    await expect(repo.findByIdForPlatformAdmin(comum!.id, daLojaB.id)).rejects.toThrow(
      /Somente Super Admin/,
    )
  })

  it('findByIdForPlatformAdmin com id inexistente: undefined para o Super Admin', async () => {
    expect(await repo.findByIdForPlatformAdmin(superAdmin, randomUUID())).toBeUndefined()
  })
})
