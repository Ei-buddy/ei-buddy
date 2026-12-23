import type { CompanyId } from '../context.js'

/**
 * Porta da pendencia de acao sensivel — NR-061, RF-103, RF-104.
 *
 * Declarada aqui, implementada por `db` (Postgres + `withTenant`). O laço em
 * `agent` consome a porta; `agent` NAO importa `db`. Fake in-memory fica no
 * agente so para teste unitario sem Postgres.
 *
 * `companyId` em toda assinatura por decisao, nao por descuido: o isolamento
 * entre empresas nao pode depender de o chamador lembrar de filtrar. Recurso
 * de outra loja parece inexistente — `undefined` / no-op, nunca o payload.
 *
 * HITL do framework (`requireToolApproval`) NAO e esta porta.
 */

/** Aceite, recusa ou expiracao. Terminais: a linha permanece (FR-011). */
export type ConfirmationDecision = 'accepted' | 'rejected' | 'expired'

export type PendingConfirmation = {
  readonly id: string
  readonly companyId: CompanyId
  readonly conversationKey: string
  readonly toolId: string
  readonly args: unknown
  readonly summary: string
  readonly expiresAt: Date
  /**
   * A partir de quando uma resposta conta como resposta a ESTA proposta.
   * Ausente = nao se sabe se ela chegou, e um aceite nao pode valer — NR-427.
   */
  readonly deliveredAt?: Date
}

/**
 * Como terminou o que foi aceito ou cancelado — NR-427.
 *
 * Fica guardado porque a resposta pode se perder no caminho: quem repete o
 * "pode" precisa saber o que ja foi gravado, e nao ouvir "nao ha proposta".
 */
export type ConfirmationOutcome = {
  /** `not_recorded`: terminou, e e CERTO que nada foi gravado. */
  readonly status: 'recorded' | 'not_recorded' | 'declined'
  /** Fatos em portugues, ja prontos para a pessoa ler. */
  readonly facts: readonly string[]
}

export type DecidedConfirmation = {
  readonly id: string
  readonly summary: string
  readonly decision: ConfirmationDecision
  readonly decidedAt: Date
  /** Ausente numa aceita = a gravacao comecou, e nao se sabe como terminou. */
  readonly outcome?: ConfirmationOutcome
}

export type ConfirmationStore = {
  /**
   * Grava a proposta. Na mesma identidade (`conversationKey` daquela loja),
   * encerra a aberta anterior como `rejected` — nao executa, nao apaga.
   */
  put(pending: PendingConfirmation): Promise<void>

  /**
   * A aberta da conversa, ou `undefined`.
   *
   * `now` entra porque o laço ja tem `ctx.now`; o store NAO filtra por
   * `expiresAt`. Pendencia vencida ainda com `resolved_at` nulo DEVE voltar,
   * para o laço emitir "expirou" em vez de sumir o texto.
   */
  getOpen(
    companyId: CompanyId,
    conversationKey: string,
    now: Date,
  ): Promise<PendingConfirmation | undefined>

  /**
   * Marca a decisao. No-op — nao lanca, nao vaza — se o id nao existe, ja
   * esta resolvido, ou pertence a outra loja. `true` so para quem decidiu: duas
   * respostas ao mesmo tempo nao decidem as duas.
   */
  resolve(companyId: CompanyId, id: string, decision: ConfirmationDecision): Promise<boolean>

  /**
   * A proposta aberta chegou a pessoa. Vale a primeira entrega: mostrar de novo
   * nao invalida a resposta a primeira. No-op se ja decidida ou de outra loja.
   */
  markDelivered(companyId: CompanyId, id: string, deliveredAt: Date): Promise<void>

  /** Guarda como terminou a que ja foi decidida. No-op se aberta ou de outra loja. */
  recordOutcome(companyId: CompanyId, id: string, outcome: ConfirmationOutcome): Promise<void>

  /** As decididas da conversa desde `since`, da mais nova para a mais antiga. */
  listDecided(
    companyId: CompanyId,
    conversationKey: string,
    since: Date,
  ): Promise<readonly DecidedConfirmation[]>
}
