import { randomUUID } from 'node:crypto'
import type { Sql } from 'postgres'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createConversationPurgeRepository,
  createConversationStore,
} from './conversation-repository.js'
import { migrate } from './migrate.js'
import { createPendingReplyStore } from './pending-reply-repository.js'
import { cnpjDeTeste, conectarComoAplicacao, type ConexaoDeAplicacao } from './test-support.js'
import { withTenant } from './tenant.js'
import { createWebhookInbox } from './webhook-inbox-repository.js'

/** A referencia da resposta que falta entregar, com a politica de acesso do banco — NR-442. */
const DATABASE_URL = process.env.DATABASE_URL
const MIGRATION_URL = process.env.DATABASE_MIGRATION_URL ?? DATABASE_URL
const DAY_MS = 24 * 60 * 60_000

describe.skipIf(!DATABASE_URL)('resposta pendente do WhatsApp — NR-442', () => {
  let admin: Sql
  let app: ConexaoDeAplicacao
  let company: string
  let neighbour: string
  const conversationKey = (companyId: string) => `wa:${companyId}:5541999990000`

  async function newCompany(prefix: string): Promise<string> {
    const id = randomUUID()
    const cnpj = cnpjDeTeste(prefix)
    await withTenant(
      app.sql,
      id,
      (tx) => tx`
        INSERT INTO companies (id, legal_name, cnpj, email, phone)
        VALUES (${id}, 'Loja da Resposta', ${cnpj}, ${`${cnpj}@loja.local`}, '41999990000')
      `,
    )
    return id
  }

  beforeAll(async () => {
    await migrate(MIGRATION_URL!)
    admin = postgres(DATABASE_URL!, { max: 3, onnotice: () => {} })
    app = await conectarComoAplicacao(admin, DATABASE_URL!)
    company = await newCompany('5')
    neighbour = await newCompany('6')
  }, 60_000)

  afterAll(async () => {
    await app?.encerrar?.()
    await admin?.end({ timeout: 5 })
  })

  const store = () => createPendingReplyStore(app.sql)
  const talk = (companyId: string, assistantBody: string, at: Date) =>
    createConversationStore(app.sql).append(companyId, {
      conversationKey: conversationKey(companyId),
      userBody: 'pergunta',
      assistantBody,
      at,
      toolCalls: undefined,
    })
  async function receive(companyId: string, count = 1): Promise<string[]> {
    const ids = Array.from({ length: count }, () => `wamid.${randomUUID()}`)
    for (const eventId of ids) {
      await createWebhookInbox(app.sql).registrar({
        provider: 'meta',
        eventId,
        companyId,
        payload: { kind: 'text', id: eventId },
        receivedAt: new Date(),
      })
    }
    return ids
  }
  const save = (companyId: string, messageIds: readonly string[], turnAt: Date, sentParts = 0) =>
    store().save(companyId, {
      messageIds,
      conversationKey: conversationKey(companyId),
      turnAt,
      sentParts,
    })

  it('acha por qualquer mensagem da rajada, e diz se a conversa seguiu', async () => {
    const turnAt = new Date('2026-12-28T12:00:00.123Z')
    const messageIds = await receive(company, 2)
    await talk(company, 'Você tem 7 cafés.', turnAt)
    await save(company, messageIds, turnAt, 1)

    const expected = {
      messageIds,
      turnAt,
      confirmationId: undefined,
      sentParts: 1,
      text: 'Você tem 7 cafés.',
      isSuperseded: false,
      wasProposalShown: false,
    }
    for (const id of messageIds) expect(await store().find(company, id)).toEqual(expected)

    await talk(company, 'Outra coisa.', new Date(turnAt.getTime() + 60_000))
    expect(await store().find(company, messageIds[0]!)).toEqual({ ...expected, isSuperseded: true })
  })

  it('a loja vizinha nao le nem escreve', async () => {
    const turnAt = new Date('2026-12-28T13:00:00.000Z')
    const [id = ''] = await receive(company)
    await talk(company, 'Segredo da loja.', turnAt)
    await save(neighbour, [id], turnAt)
    expect(await store().find(company, id)).toBeUndefined()

    await save(company, [id], turnAt)
    expect(await store().find(neighbour, id)).toBeUndefined()
    expect(await store().find(company, id)).toMatchObject({ text: 'Segredo da loja.' })
  })

  it('sem texto na conversa, ou depois do expurgo, nao ha resposta guardada', async () => {
    const turnAt = new Date('2026-12-28T14:00:00.000Z')
    const [id = ''] = await receive(company)
    await save(company, [id], turnAt)
    expect(await store().find(company, id)).toBeUndefined()

    await talk(company, 'Resposta.', turnAt)
    await save(company, [id], turnAt)
    expect(await store().find(company, id)).toBeDefined()
    await createConversationPurgeRepository(app.sql).deleteMessagesOlderThan(
      company,
      new Date(turnAt.getTime() + 30 * DAY_MS),
      30 * DAY_MS,
    )
    expect(await store().find(company, id)).toBeUndefined()
  })
})
