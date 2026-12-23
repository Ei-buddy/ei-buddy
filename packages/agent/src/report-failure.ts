import type { ExecutionContext } from '@na-regua/core'

/**
 * Para onde vai a falha que a conversa esconde: a dona recebe uma frase, e quem
 * chamou, uma resposta normal. Nunca espera e nunca lanca. Quem implementa decide
 * o que sai do erro — o agente nao conhece o destino.
 * `tool` e a ferramenta que quebrou; sem ela, foi o turno. `ctx` so falta quando a
 * falha e justamente a falta dele. O erro tem dado da linha: nao va com ele para o log.
 */
export type ReportAgentFailure = (
  error: unknown,
  ctx: ExecutionContext | undefined,
  tool?: string,
) => void
