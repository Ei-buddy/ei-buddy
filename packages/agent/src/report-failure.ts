import type { ExecutionContext } from '@na-regua/core'

/**
 * Para onde vai a falha que a conversa esconde: a dona recebe uma frase, e quem
 * chamou, uma resposta normal. Nunca espera e nunca lanca. Quem implementa decide
 * o que sai do erro — o agente nao conhece o destino.
 */
export type ReportAgentFailure = (error: unknown, ctx: ExecutionContext) => void
