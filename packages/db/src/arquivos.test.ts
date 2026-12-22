import { randomUUID } from 'node:crypto'
import postgres, { type Sql } from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createFileRepository } from './file-repository.js'
import { migrate } from './migrate.js'
import { createProductRepository } from './registration-repositories.js'
import { createSupportInboxRepository } from './support-inbox-repository.js'
import { createSupportRepository } from './support-repository.js'
import { withTenant } from './tenant.js'
import { cnpjDeTeste, conectarComoAplicacao, type ConexaoDeAplicacao } from './test-support.js'

/**
 * O registro dos arquivos no banco — NR-285.
 *
 * O que so o banco prova: uma loja nao ve nem cita o arquivo da outra, o que
 * esta em uso nao e apagado, e o anexo so atravessa empresas pela funcao do
 * Super Admin.
 */

const DATABASE_URL = process.env.DATABASE_URL
const MIGRATION_URL = process.env.DATABASE_MIGRATION_URL ?? DATABASE_URL

describe.skipIf(!DATABASE_URL)('arquivos — NR-285', () => {
  let admin: Sql
  let aplicacao: ConexaoDeAplicacao
  let sql: Sql
  let empresaA: string
  let empresaB: string
  let usuario: string
  let superAdmin: string

  const AGORA = new Date('2026-12-22T12:00:00.000Z')
  const ONTEM = new Date('2026-12-21T11:00:00.000Z')

  const arquivos = () => createFileRepository(sql)

  const enviar = (companyId: string, purpose: 'product' | 'ticket', createdAt = AGORA) => {
    const id = randomUUID()
    return arquivos().create({
      id,
      companyId,
      purpose,
      fileName: 'foto do balcão.jpg',
      contentType: 'image/jpeg',
      byteSize: 1000,
      storagePath: `${companyId}/${id}.jpg`,
      createdBy: usuario,
      createdAt,
    })
  }

  const criarProduto = (companyId: string, photoId: string | null) =>
    createProductRepository(sql).create({
      companyId,
      description: 'Café torrado 500g',
      internalCode: `PROD-${randomUUID().slice(0, 8)}`,
      unitOfMeasure: 'un',
      salePriceCents: 2000,
      costPriceCents: 1000,
      minStock: 0,
      ncm: null,
      cfop: null,
      taxSituationCode: null,
      nbsCode: null,
      photoId,
      createdBy: usuario,
      createdAt: AGORA,
    })

  const abrirChamado = (companyId: string, attachmentId: string | null) =>
    createSupportRepository(sql).open({
      companyId,
      subject: 'A nota não sai',
      category: 'tecnico',
      body: 'Aparece um erro ao emitir, segue o print.',
      attachmentId,
      authorName: 'Dona',
      createdBy: usuario,
      createdAt: AGORA,
    })

  async function criarEmpresa(cnpj: string): Promise<string> {
    const id = randomUUID()
    await withTenant(
      sql,
      id,
      (tx) => tx`
        INSERT INTO companies (id, legal_name, cnpj, email, phone)
        VALUES (${id}, 'Loja', ${cnpj}, ${`a@${cnpj}.local`}, '41999990000')
      `,
    )
    return id
  }

  beforeAll(async () => {
    await migrate(MIGRATION_URL!)
    admin = postgres(DATABASE_URL!, { max: 4, onnotice: () => {} })
    aplicacao = await conectarComoAplicacao(admin, DATABASE_URL!)
    sql = aplicacao.sql
    empresaA = await criarEmpresa(cnpjDeTeste('4'))
    empresaB = await criarEmpresa(cnpjDeTeste('5'))
    usuario = randomUUID()
    superAdmin = randomUUID()
    await admin`
      INSERT INTO users (id, name, email)
      VALUES (${usuario}, 'Dona', ${`arq${usuario}@local`}),
             (${superAdmin}, 'Equipe', ${`arq${superAdmin}@local`})
    `
    await admin`
      INSERT INTO platform_admins (user_id, granted_by) VALUES (${superAdmin}, ${superAdmin})
    `
  }, 60_000)

  afterAll(async () => {
    if (sql) {
      for (const empresa of [empresaA, empresaB].filter(Boolean)) {
        await withTenant(sql, empresa, async (tx) => {
          await tx`DELETE FROM ticket_messages`
          await tx`DELETE FROM support_tickets`
          await tx`DELETE FROM products`
          await tx`DELETE FROM attachments`
          await tx`DELETE FROM companies`
        })
      }
      await admin`DELETE FROM platform_admins WHERE user_id = ${superAdmin}`
      await admin`DELETE FROM users WHERE id IN ${admin([usuario, superAdmin])}`
      await aplicacao.encerrar()
    }
    await admin?.end({ timeout: 5 })
  })

  it('a loja acha o arquivo dela, com o caminho; a outra nao', async () => {
    const f = await enviar(empresaA, 'product')
    expect(f).toEqual({
      id: f.id,
      fileName: 'foto do balcão.jpg',
      contentType: 'image/jpeg',
      byteSize: 1000,
    })
    expect(await arquivos().find(empresaA, f.id)).toEqual({
      ...f,
      storagePath: `${empresaA}/${f.id}.jpg`,
    })
    expect(await arquivos().find(empresaB, f.id)).toBeUndefined()
  })

  it('soma so o espaco da propria loja', async () => {
    const antes = await arquivos().usedBytes(empresaB)
    await enviar(empresaA, 'product')
    expect(await arquivos().usedBytes(empresaB)).toBe(antes)
    await enviar(empresaB, 'product')
    expect(await arquivos().usedBytes(empresaB)).toBe(antes + 1000)
  })

  it('o produto nasce com foto, troca e fica sem', async () => {
    const produtos = createProductRepository(sql)
    const [um, dois] = [await enviar(empresaA, 'product'), await enviar(empresaA, 'product')]
    const p = await criarProduto(empresaA, um.id)
    expect(p.photoId).toBe(um.id)

    const trocado = await produtos.update(empresaA, p.id, { photoId: dois.id }, usuario)
    expect(trocado?.photoId).toBe(dois.id)
    /* Editar outra coisa nao mexe na foto. */
    const outro = await produtos.update(empresaA, p.id, { salePriceCents: 2500 }, usuario)
    expect(outro?.photoId).toBe(dois.id)

    const sem = await produtos.update(empresaA, p.id, { photoId: null }, usuario)
    expect(sem?.photoId).toBeNull()
    expect((await produtos.findById(empresaA, p.id))?.photoId).toBeNull()
  })

  /* 23503 vira "um dos registros informados nao existe" na api. */
  it('nem o produto nem o chamado citam arquivo de outra loja', async () => {
    const daB = await enviar(empresaB, 'product')
    await expect(criarProduto(empresaA, daB.id)).rejects.toMatchObject({ code: '23503' })
    await expect(abrirChamado(empresaA, daB.id)).rejects.toMatchObject({ code: '23503' })
  })

  it('apaga so o que ninguem cita e ja passou do prazo', async () => {
    const solto = await enviar(empresaA, 'product', ONTEM)
    const daFoto = await enviar(empresaA, 'product', ONTEM)
    const doChamado = await enviar(empresaA, 'ticket', ONTEM)
    const recente = await enviar(empresaA, 'product', AGORA)
    const daOutra = await enviar(empresaB, 'product', ONTEM)
    await criarProduto(empresaA, daFoto.id)
    await abrirChamado(empresaA, doChamado.id)

    const apagados = await arquivos().removeUnused(empresaA, new Date('2026-12-21T12:00:00Z'))

    expect(apagados).toEqual([`${empresaA}/${solto.id}.jpg`])
    for (const f of [daFoto, doChamado, recente]) {
      expect(await arquivos().find(empresaA, f.id)).toBeDefined()
    }
    expect(await arquivos().find(empresaB, daOutra.id)).toBeDefined()
  })

  it('o anexo aparece na conversa da loja, e mensagem sem anexo fica sem', async () => {
    const anexo = await enviar(empresaA, 'ticket')
    const chamado = await abrirChamado(empresaA, anexo.id)
    expect(chamado.messages.map((m) => m.attachment)).toEqual([anexo])

    const respondido = await createSupportRepository(sql).reply({
      companyId: empresaA,
      ticketId: chamado.id,
      body: 'Mais um detalhe.',
      attachmentId: null,
      authorName: 'Dona',
      createdAt: new Date(AGORA.getTime() + 1000),
    })
    expect(respondido?.messages.map((m) => m.attachment)).toEqual([anexo, null])
  })

  describe('Super Admin', () => {
    it('ve o anexo do chamado de qualquer loja', async () => {
      const fila = createSupportInboxRepository(sql)
      const anexo = await enviar(empresaA, 'ticket')
      const chamado = await abrirChamado(empresaA, anexo.id)

      const visto = await fila.find(superAdmin, chamado.id)
      expect(visto?.messages.map((m) => m.attachment)).toEqual([anexo])
      expect(await fila.attachment(superAdmin, anexo.id)).toEqual({
        ...anexo,
        storagePath: `${empresaA}/${anexo.id}.jpg`,
      })
    })

    /* A funcao atravessa empresas: ela serve ao chamado, e nao de atalho para
       qualquer arquivo de qualquer loja. */
    it('nao abre por ali arquivo que nao e de chamado', async () => {
      const fila = createSupportInboxRepository(sql)
      const foto = await enviar(empresaA, 'product')
      await criarProduto(empresaA, foto.id)
      expect(await fila.attachment(superAdmin, foto.id)).toBeUndefined()
      expect(await fila.attachment(superAdmin, 'nao-e-uuid')).toBeUndefined()
    })

    it('quem nao e Super Admin e recusado pelo banco', async () => {
      const fila = createSupportInboxRepository(sql)
      const anexo = await enviar(empresaA, 'ticket')
      const chamado = await abrirChamado(empresaA, anexo.id)
      await expect(fila.attachment(usuario, anexo.id)).rejects.toThrow('Somente Super Admin')
      await expect(
        sql`SELECT * FROM platform_support_attachments(${usuario}, ${chamado.id})`,
      ).rejects.toThrow('Somente Super Admin')
    })
  })
})
