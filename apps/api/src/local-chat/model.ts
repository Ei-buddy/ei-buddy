import type { AgentRuntime } from '@na-regua/agent'
import { PHRASEBOOK } from '@na-regua/agent/test-support'
import { calculateAiCostUsdMicros, findModelPrice } from '@na-regua/core'
import type { ChatModel } from '@na-regua/whatsapp/fake-meta/chat'
import type { ModelChoice } from './settings.js'

/**
 * O que uma mensagem costuma consumir, para a estimativa. O mesmo número dos
 * evals: docs/arquitetura/analise-de-infra-do-agente.md#tokens-por-turno.
 */
const TYPICAL_USAGE = { inputTokens: 44_000, cachedInputTokens: 0, outputTokens: 280 }

const USD_MICROS = 1_000_000

/** Como a tela apresenta o modelo em uso. */
export function describeModel(choice: {
  readonly requested: ModelChoice
  readonly used: ModelChoice
  readonly modelName: string
  readonly spending: Spending
}): ChatModel {
  if (choice.used === 'double') {
    const notice =
      choice.requested === 'real'
        ? 'Você pediu o modelo real, mas falta OPENAI_API_KEY no .env. O dublê responde no lugar, sem custo.'
        : 'Respostas prontas, sem custo. Para o modelo de verdade: pnpm chat:local --modelo=real'
    return { kind: 'double', title: 'Modelo dublê.', notice, phrases: PHRASEBOOK }
  }

  return {
    kind: 'real',
    title: `Modelo real (${choice.modelName}).`,
    notice: `Cada mensagem é cobrada na conta da OpenAI${typicalCost(choice.modelName)}.`,
    phrases: [],
    describeCost: choice.spending.describe,
  }
}

function typicalCost(modelName: string): string {
  const price = findModelPrice(modelName, new Date())
  if (price === undefined) return ', e o preço deste modelo não está na tabela'
  return `: cerca de ${dollars(calculateAiCostUsdMicros(TYPICAL_USAGE, price))} por mensagem`
}

export type Spending = {
  readonly describe: () => string
  /** O mesmo registro de custo da api, somando também para a tela. */
  readonly watch: (
    aiTurns: NonNullable<AgentRuntime['aiTurns']>,
  ) => NonNullable<AgentRuntime['aiTurns']>
}

export function trackSpending(onChange: () => void): Spending {
  let turns = 0
  let unpricedTurns = 0
  let totalUsdMicros = 0

  return {
    describe: () => {
      const total = `Gasto desde que o chat subiu: ${dollars(totalUsdMicros)} em ${turns} resposta(s).`
      return unpricedTurns === 0 ? total : `${total} Sem preço conhecido: ${unpricedTurns}.`
    },
    watch: (aiTurns) => ({
      record: async (turn) => {
        turns += 1
        totalUsdMicros += turn.costUsdMicros ?? 0
        if (turn.costUsdMicros === null) unpricedTurns += 1
        onChange()
        await aiTurns.record(turn)
      },
    }),
  }
}

function dollars(usdMicros: number): string {
  return `US$ ${(usdMicros / USD_MICROS).toFixed(4).replace('.', ',')}`
}
