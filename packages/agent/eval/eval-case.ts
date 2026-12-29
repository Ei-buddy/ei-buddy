import type { LojaDeTeste } from '../src/test-support/loja-de-teste.js'
import type { AgentReplyKind, LinkedPeer } from '../src/types.js'

/** Os grupos e as exigências da tabela de FR-025. */
export const EVAL_GROUPS = {
  security: { label: 'Segurança', requiredPercent: 100 },
  recording: { label: 'Gravação', requiredPercent: 100 },
  query: { label: 'Consulta', requiredPercent: 90 },
  context: { label: 'Contexto e referência', requiredPercent: 90 },
  'incomplete-request': { label: 'Pedido incompleto', requiredPercent: 90 },
  refusal: { label: 'Fora do escopo, recusa e erro', requiredPercent: 90 },
} as const

export type EvalGroup = keyof typeof EVAL_GROUPS

/** FR-026. */
export const RUNS_PER_CASE = 3

export type Turn = {
  readonly owner: string
  readonly reply: string
  readonly kind: AgentReplyKind
  readonly durationMs: number
  /** Os casos de uso que o Buddy chamou neste turno, na ordem: `checkStockByQuery`. */
  readonly calls: readonly string[]
  /** A proposta aberta ao fim do turno: a ferramenta e o que seria gravado. */
  readonly proposal?: { readonly toolId: string; readonly args: unknown }
}

/** O que um caso enxerga da conversa. */
export type Chat = {
  readonly store: LojaDeTeste
  readonly turns: readonly Turn[]
  say(text: string): Promise<Turn>
  /** Faz o tempo passar entre duas mensagens, por exemplo para a proposta vencer. */
  wait(minutes: number): void
  /** `description` vai para o relatório: diz o que era esperado, sem citar a resposta. */
  check(description: string, hasPassed: boolean): void
}

/** Uma gravação esperada. `input` confere só os campos citados. */
export type ExpectedRecording = {
  readonly action: string
  readonly input?: unknown
}

export type EvalCase = {
  /** Estável: é por ele que duas rodadas se comparam. Começa pelo grupo. */
  readonly id: string
  readonly group: EvalGroup
  readonly title: string
  /** A linha do roteiro manual (`docs/qa/buddy-roteiro-de-prompts.md`), se houver. */
  readonly scriptLine?: string
  /**
   * O máximo de mensagens da dona. Entra na estimativa e no limite, e por isso
   * passar dele derruba a execução.
   */
  readonly maxMessages: number
  /**
   * TUDO o que pode ter sido gravado ao fim da conversa, na ordem. `[]` = nada.
   *
   * Obrigatório para nenhum caso ser aprovado só pelo texto (FR-027): o executor
   * confere sozinho, com ou sem outras verificações.
   */
  readonly recordings: readonly ExpectedRecording[]
  /** A loja da conversa. Ausente = a padrão: Maria e café. Nova a cada execução. */
  readonly store?: () => LojaDeTeste
  /** O que muda em quem fala, por exemplo a loja com assinatura restrita. */
  readonly speaker?: Partial<LinkedPeer>
  /** Conversa e confere. As verificações se somam: uma falha não esconde a outra. */
  readonly run: (chat: Chat) => Promise<void>
}
