import type { Channel, CompanyId, UserId } from '../context.js'

/**
 * Como terminou um turno do Buddy — FR-017, M5.
 *
 * Conjunto fechado, com CHECK igual em `ai_turns`. Cada turno recebe UM valor,
 * o primeiro que valer nesta ordem:
 *
 * - `failed`: erro inesperado, consulta ou gravacao que quebrou, ou resposta
 *   vazia. A dona nao foi atendida.
 * - `recorded`: a proposta pendente foi aceita e gravada.
 * - `corrected`: a dona corrigiu ou ressalvou a proposta pendente. Fica no turno
 *   da correcao, e nao no da proposta errada, porque o registro nao e editado.
 * - `proposed`: terminou pedindo confirmacao de uma proposta.
 * - `declined`: a dona recusou a proposta, sem corrigir.
 * - `answered`: terminou so em resposta, inclusive pergunta e recusa explicada.
 *
 * M5 = os turnos que nao sao `failed` nem `corrected`, sobre todos. `declined`
 * e separado de `answered` para a definicao poder mudar sem perder historico.
 */
export const AI_TURN_OUTCOMES = [
  'failed',
  'recorded',
  'corrected',
  'proposed',
  'declined',
  'answered',
] as const

export type AiTurnOutcome = (typeof AI_TURN_OUTCOMES)[number]

/** O consumo de um turno: a soma de todas as etapas de modelo. */
export type AiTurnUsage = {
  /** Como em `AGENT_MODEL`, com o provedor: `openai/gpt-6-luna`. */
  readonly model: string
  readonly steps: number
  /** Total de entrada, com os tokens em cache JA incluidos. */
  readonly inputTokens: number
  readonly cachedInputTokens: number
  readonly outputTokens: number
  /** Falso quando o provedor nao informou o consumo de alguma etapa. */
  readonly isComplete: boolean
}

export type NewAiTurn = {
  readonly companyId: CompanyId
  /**
   * Quem falou com o Buddy. NAO e gravado: serve so para o banco marcar o turno
   * feito em sessao de Super Admin, que nao conta como uso da loja (NR-410).
   */
  readonly actorId: UserId
  readonly channel: Channel
  readonly model: string
  readonly steps: number
  readonly inputTokens: number
  readonly cachedInputTokens: number
  readonly outputTokens: number
  /** Milionesimos de dolar. Nulo = custo desconhecido, que nunca e zero. */
  readonly costUsdMicros: number | null
  readonly durationMs: number
  readonly outcome: AiTurnOutcome
  readonly occurredAt: Date
}

/** O consumo de uma loja no mes civil, no fuso configurado. */
export type AiMonthlyUsage = {
  /** Soma so dos turnos com custo conhecido. */
  readonly costUsdMicros: number
  /** Turnos com custo nulo: ficam fora da soma, e por isso sao contados. */
  readonly unpricedTurns: number
}

/** Nao edita nem apaga: o preco de um turno passado nao muda (FR-019). */
export type AiTurnRepository = {
  record(turn: NewAiTurn): Promise<void>
  /** O mes e o que contem `at`. */
  monthlyUsage(companyId: CompanyId, at: Date): Promise<AiMonthlyUsage>
}
