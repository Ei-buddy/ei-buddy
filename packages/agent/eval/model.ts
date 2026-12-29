import { DEFAULT_AGENT_MODEL } from '@na-regua/env'
import type { CreateBuddyBrainOptions } from '../src/buddy-brain.js'

export type AgentModel = CreateBuddyBrainOptions['model']

export type EvalModel = {
  readonly name: string
  readonly origin: 'AGENT_MODEL' | 'padrão da api'
}

/** A rodada não pode começar. A mensagem diz à pessoa o que fazer. */
export class EvalBlockedError extends Error {
  override readonly name = 'EvalBlockedError'
}

/** Vazio conta como ausente: é como uma variável não preenchida chega do GitHub. */
export function resolveEvalModel(env: NodeJS.ProcessEnv): EvalModel {
  const configured = env.AGENT_MODEL?.trim() ?? ''
  if (configured === '') return { name: DEFAULT_AGENT_MODEL, origin: 'padrão da api' }
  return { name: configured, origin: 'AGENT_MODEL' }
}

/** O modelo real, montado como `modeloDoAgente` em `apps/api`. */
export function realModel(name: string, env: NodeJS.ProcessEnv): AgentModel {
  const apiKey = env.OPENAI_API_KEY?.trim() ?? ''
  if (apiKey === '') {
    throw new EvalBlockedError(
      'Falta a OPENAI_API_KEY. Preencha no .env da raiz ou no ambiente e rode de novo.',
    )
  }
  return { id: name as `${string}/${string}`, apiKey }
}
