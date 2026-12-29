import type { AiTurnUsage } from '@na-regua/core'
import type { SnapshotDeTurno } from './conversation-context.js'
import type { TurnClosing } from './turn-closing.js'

/** O que interessa do evento `onStepFinish` do Mastra. */
export type StepFinished = {
  readonly finishReason?: string | undefined
  readonly usage?:
    | {
        readonly inputTokens?: number | undefined
        readonly outputTokens?: number | undefined
        readonly cachedInputTokens?: number | undefined
      }
    | undefined
  readonly content?: unknown
}

/**
 * Soma o consumo do turno, etapa por etapa — FR-017.
 *
 * Le de `onStepFinish`, e nao de `result.totalUsage`: se o provedor cai na
 * terceira etapa, `generate` lança e nao ha resultado, mas as duas primeiras ja
 * foram cobradas. O evento tambem chega para a resposta que um processador
 * mandou refazer, que custa igual.
 *
 * No Mastra 1.91, `usage` e `totalUsage` do resultado sao AMBOS a soma das
 * etapas (o comentario do tipo ainda diz que `usage` e so a ultima), e uma etapa
 * sem consumo deixa a soma inteira indefinida. O teste prende isso.
 */
export class TurnUsageCollector {
  private steps = 0
  private inputTokens = 0
  private cachedInputTokens = 0
  private outputTokens = 0
  private isComplete = true
  private lastToolStepBroke = false

  constructor(private readonly model: string) {}

  add(step: StepFinished): void {
    this.readToolResults(step.content)
    /* Chamada que falhou no provedor: nao houve resposta, nem cobranca. */
    if (step.finishReason === 'error') return

    const input = step.usage?.inputTokens
    const output = step.usage?.outputTokens
    this.steps += 1
    this.isComplete &&= input !== undefined && output !== undefined
    this.inputTokens += input ?? 0
    this.outputTokens += output ?? 0
    /* A OpenAI ja conta o cache dentro da entrada. O limite vale para provedor
       que informe por fora: melhor cobrar a menos que perder o registro. */
    this.cachedInputTokens += Math.min(step.usage?.cachedInputTokens ?? 0, input ?? 0)
  }

  /** A ultima consulta ou gravacao do turno quebrou, e nada a refez depois. */
  get hasBrokenTool(): boolean {
    return this.lastToolStepBroke
  }

  total(): AiTurnUsage {
    return {
      model: this.model,
      steps: this.steps,
      inputTokens: this.inputTokens,
      cachedInputTokens: this.cachedInputTokens,
      outputTokens: this.outputTokens,
      isComplete: this.isComplete,
    }
  }

  private readToolResults(content: unknown): void {
    if (!Array.isArray(content)) return
    const results = (content as readonly ToolResultPart[]).filter((p) => p.type === 'tool-result')
    if (results.length === 0) return
    this.lastToolStepBroke = results.some((p) => p.output?.type?.startsWith('error-') === true)
  }
}

type ToolResultPart = {
  readonly type?: string
  /** Excecao na tool vira `error-text` ou `error-json`; recusa de negocio, nao. */
  readonly output?: { readonly type?: string }
}

/** O turno parou no meio. Leva o que ja foi consumido, porque foi cobrado. */
export type TurnProgress = {
  readonly closing: TurnClosing
  readonly snapshot: SnapshotDeTurno
}

export class InterruptedTurnError extends Error {
  override readonly name = 'InterruptedTurnError'

  constructor(
    readonly usage: AiTurnUsage,
    cause: unknown,
    /** O que as ferramentas fizeram antes da queda; ausente = nada. */
    readonly progress?: TurnProgress,
  ) {
    super('O turno do Buddy foi interrompido.', { cause })
  }
}

/** Como a tabela de precos chama o modelo: a mesma string de `AGENT_MODEL`. */
export function modelName(model: unknown): string {
  if (typeof model === 'string') return model
  if (typeof model !== 'object' || model === null) return UNKNOWN_MODEL
  const { id, modelId } = model as { readonly id?: unknown; readonly modelId?: unknown }
  if (typeof id === 'string') return id
  return typeof modelId === 'string' ? modelId : UNKNOWN_MODEL
}

/** Sem preco na tabela, entao o custo sai nulo e nao errado. */
const UNKNOWN_MODEL = 'unknown'
