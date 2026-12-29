import type {
  ConfirmationDecision,
  ConfirmationOutcome,
  ConfirmationStore,
  DecidedConfirmation,
  PendingConfirmation,
} from '@na-regua/core'
import type { Sql, TransactionSql } from 'postgres'
import { withTenant } from './tenant.js'

/**
 * Store Postgres da pendencia de acao sensivel — NR-061, US2 + US5.
 *
 * Porta em `core`; so `apps/api/src/composition.ts` instancia. `agent` nao
 * importa este modulo. Todo metodo passa por `withTenant`: o tenant e o
 * `companyId` da assinatura (contexto), nunca o UUID embutido na chave se
 * divergir. Loja B le ausencia, nunca o payload da A.
 *
 * `resolve` NAO apaga (FR-011; CHECK da 0007). `getOpen` NAO filtra
 * `expires_at` — a expirada ainda aberta volta para o laço marcar `expired`.
 * `number_from` vazio recusa o `put` (fail-closed; UNIQUE com NULL nao impede
 * duplicata). Nao grava `messages` — historico e NR-062.
 *
 * A entrega e o desfecho (NR-427) moram no `payload`, que ja e jsonb: a coluna
 * `decision` diz so quem decidiu, e o CHECK dela nao muda.
 */

/** Teto da leitura: a tela do aplicativo nao guarda mais propostas que isto. */
const MAXIMO_DE_DECIDIDAS = 50

type CanalDaIdentidade = 'app' | 'whatsapp'

type Identidade = {
  readonly channel: CanalDaIdentidade
  readonly numberFrom: string
}

type Payload = {
  readonly toolId: string
  readonly args: unknown
  readonly summary: string
  readonly conversationKey: string
  /** ISO-8601. */
  readonly deliveredAt?: string
  readonly outcome?: ConfirmationOutcome
}

type LinhaDecidida = {
  id: string
  payload: Payload
  decision: ConfirmationDecision
  resolved_at: Date
}

type LinhaAberta = {
  id: string
  company_id: string
  action: string
  payload: Payload
  expires_at: Date
}

function identidadeDaChave(conversationKey: string): Identidade | undefined {
  const partes = conversationKey.split(':')
  if (partes.length < 3) return undefined
  const prefixo = partes[0]
  const numberFrom = partes.slice(2).join(':')
  if (prefixo === 'app') return { channel: 'app', numberFrom }
  if (prefixo === 'wa') return { channel: 'whatsapp', numberFrom }
  return undefined
}

function exigirIdentidade(conversationKey: string): Identidade {
  const identidade = identidadeDaChave(conversationKey)
  if (identidade === undefined || identidade.numberFrom.trim() === '') {
    throw new Error(
      'put recusou conversa sem interlocutor (number_from vazio). ' +
        'A identidade precisa de canal e peer/userId — fail-closed, NR-061.',
    )
  }
  return identidade
}

function paraPendencia(linha: LinhaAberta): PendingConfirmation {
  return {
    id: linha.id,
    companyId: linha.company_id,
    conversationKey: linha.payload.conversationKey,
    toolId: linha.action,
    args: linha.payload.args,
    summary: linha.payload.summary,
    expiresAt: linha.expires_at,
    ...(linha.payload.deliveredAt === undefined
      ? {}
      : { deliveredAt: new Date(linha.payload.deliveredAt) }),
  }
}

function paraDecidida(linha: LinhaDecidida): DecidedConfirmation {
  const { summary, outcome } = linha.payload
  return {
    id: linha.id,
    summary,
    decision: linha.decision,
    decidedAt: linha.resolved_at,
    ...(outcome === undefined ? {} : { outcome }),
  }
}

async function upsertConversa(
  tx: TransactionSql,
  companyId: string,
  identidade: Identidade,
): Promise<string> {
  const [vigente] = await tx<{ id: string }[]>`
    SELECT id FROM conversations
     WHERE company_id = ${companyId}
       AND channel = ${identidade.channel}
       AND number_from = ${identidade.numberFrom}
       AND deleted_at IS NULL
  `
  if (vigente !== undefined) return vigente.id

  const [inserida] = await tx<{ id: string }[]>`
    INSERT INTO conversations (company_id, channel, number_from)
    VALUES (${companyId}, ${identidade.channel}, ${identidade.numberFrom})
    ON CONFLICT (company_id, channel, number_from) WHERE deleted_at IS NULL
      DO NOTHING
    RETURNING id
  `
  if (inserida !== undefined) return inserida.id

  const [corrida] = await tx<{ id: string }[]>`
    SELECT id FROM conversations
     WHERE company_id = ${companyId}
       AND channel = ${identidade.channel}
       AND number_from = ${identidade.numberFrom}
       AND deleted_at IS NULL
  `
  if (corrida === undefined) {
    throw new Error(
      'put nao conseguiu obter a identidade da conversa apos o upsert. ' +
        'A corrida no unico parcial deveria ter deixado uma row vigente.',
    )
  }
  return corrida.id
}

export function createConfirmationStore(sql: Sql): ConfirmationStore {
  return {
    put: async (pending) => {
      const identidade = exigirIdentidade(pending.conversationKey)
      const payload: Payload = {
        toolId: pending.toolId,
        args: pending.args,
        summary: pending.summary,
        conversationKey: pending.conversationKey,
      }

      await withTenant(sql, pending.companyId, async (tx) => {
        const conversationId = await upsertConversa(tx, pending.companyId, identidade)

        await tx`
          UPDATE confirmations
             SET resolved_at = now(),
                 decision = 'rejected'
           WHERE company_id = ${pending.companyId}
             AND conversation_id = ${conversationId}
             AND resolved_at IS NULL
        `

        await tx`
          INSERT INTO confirmations
            (id, company_id, conversation_id, action, payload, expires_at)
          VALUES (
            ${pending.id},
            ${pending.companyId},
            ${conversationId},
            ${pending.toolId},
            ${sql.json(payload as Parameters<Sql['json']>[0])},
            ${pending.expiresAt}
          )
        `
      })
    },

    getOpen: async (companyId, conversationKey, _now) => {
      const identidade = identidadeDaChave(conversationKey)
      if (identidade === undefined || identidade.numberFrom.trim() === '') {
        return undefined
      }

      const [linha] = await withTenant(
        sql,
        companyId,
        (tx) => tx<LinhaAberta[]>`
          SELECT c.id, c.company_id, c.action, c.payload, c.expires_at
            FROM confirmations c
            JOIN conversations v ON v.id = c.conversation_id
           WHERE c.company_id = ${companyId}
             AND v.channel = ${identidade.channel}
             AND v.number_from = ${identidade.numberFrom}
             AND v.deleted_at IS NULL
             AND c.resolved_at IS NULL
        `,
      )

      return linha === undefined ? undefined : paraPendencia(linha)
    },

    resolve: async (companyId, id, decision: ConfirmationDecision) => {
      /* Ja resolvida / id de outra loja / inexistente: o WHERE vira no-op. */
      const resolved = await withTenant(
        sql,
        companyId,
        (tx) => tx`
          UPDATE confirmations
             SET resolved_at = now(),
                 decision = ${decision}
           WHERE id = ${id}
             AND company_id = ${companyId}
             AND resolved_at IS NULL
        `,
      )
      return resolved.count > 0
    },

    markDelivered: async (companyId, id, deliveredAt) => {
      const entrega = { deliveredAt: deliveredAt.toISOString() }
      await withTenant(
        sql,
        companyId,
        (tx) => tx`
          UPDATE confirmations
             SET payload = payload || ${sql.json(entrega)}
           WHERE id = ${id}
             AND company_id = ${companyId}
             AND resolved_at IS NULL
             AND payload->>'deliveredAt' IS NULL
        `,
      )
    },

    recordOutcome: async (companyId, id, outcome) => {
      await withTenant(
        sql,
        companyId,
        (tx) => tx`
          UPDATE confirmations
             SET payload = payload || ${sql.json({ outcome } as unknown as Parameters<Sql['json']>[0])}
           WHERE id = ${id}
             AND company_id = ${companyId}
             AND resolved_at IS NOT NULL
        `,
      )
    },

    listDecided: async (companyId, conversationKey, since) => {
      const identidade = identidadeDaChave(conversationKey)
      if (identidade === undefined || identidade.numberFrom.trim() === '') return []

      const linhas = await withTenant(
        sql,
        companyId,
        (tx) => tx<LinhaDecidida[]>`
          SELECT c.id, c.payload, c.decision, c.resolved_at
            FROM confirmations c
            JOIN conversations v ON v.id = c.conversation_id
           WHERE c.company_id = ${companyId}
             AND v.channel = ${identidade.channel}
             AND v.number_from = ${identidade.numberFrom}
             AND v.deleted_at IS NULL
             AND c.resolved_at >= ${since}
           ORDER BY c.resolved_at DESC
           LIMIT ${MAXIMO_DE_DECIDIDAS}
        `,
      )
      return linhas.map(paraDecidida)
    },
  }
}
