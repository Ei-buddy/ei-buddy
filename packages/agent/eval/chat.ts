import type { AiTurnUsage } from '@na-regua/core'
import { createBuddyBrain, type BuddyBrain } from '../src/buddy-brain.js'
import type { AgentUseCases } from '../src/catalog.js'
import { InMemoryConfirmations } from '../src/confirmations.js'
import { InMemoryConversationStore } from '../src/conversations.js'
import { createAgentRuntime } from '../src/create-runtime.js'
import { chaveDaConversa } from '../src/format.js'
import { CONFIRMATION_TTL_MS, processMessage } from '../src/process-message.js'
import { confirmDelivery } from '../src/proposal-delivery.js'
import { AGORA, criarLojaDeTeste, type LojaDeTeste } from '../src/test-support/loja-de-teste.js'
import { InterruptedTurnError } from '../src/turn-usage.js'
import type { LinkedPeer } from '../src/types.js'
import type { RunBudget } from './budget.js'
import type { Chat, EvalCase, Turn } from './eval-case.js'
import type { AgentModel } from './model.js'
import { causeChain, providerFailureOf, type ProviderFailure } from './provider-failure.js'

const PEER = '5511999990000'

const OWNER: LinkedPeer = {
  companyId: 'emp-A',
  userId: 'user-A',
  role: 'owner',
  userName: 'Ana Silva',
  companyName: 'Mercearia Sol',
}

export type ChatUsage = {
  readonly inputTokens: number
  readonly cachedInputTokens: number
  readonly outputTokens: number
  readonly costUsdMicros: number
  /** Falso = houve consumo que o provedor não informou, e o custo é só um piso. */
  readonly isCostComplete: boolean
}

/** Para a rodada: o provedor falhou, e isso não diz nada sobre o Buddy. */
export class ProviderFailureError extends Error {
  override readonly name = 'ProviderFailureError'
  constructor(readonly failure: ProviderFailure) {
    super(failure.code)
  }
}

/** Para a rodada: a próxima mensagem poderia passar do limite. */
export class LimitReachedError extends Error {
  override readonly name = 'LimitReachedError'
}

/** O turno quebrou por nossa conta. Reprova a execução. */
export class BuddyCrashError extends Error {
  override readonly name = 'BuddyCrashError'
}

export type ChatDeps = {
  readonly model: AgentModel
  readonly budget: RunBudget
  readonly messageTimeoutMs: number
}

/** Uma conversa nova: loja, memória e propostas próprias, com o consumo medido. */
export class EvalChat implements Chat {
  readonly store: LojaDeTeste
  readonly turns: Turn[] = []
  readonly failedChecks: string[] = []

  private readonly runtime
  private readonly confirmations = new InMemoryConfirmations()
  private readonly speaker: LinkedPeer
  private now = AGORA
  private calls: string[] = []
  private sent = 0
  private isSettled = true
  private turnError: ProviderFailureError | BuddyCrashError | undefined
  private consumption: ChatUsage = {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    costUsdMicros: 0,
    isCostComplete: true,
  }

  constructor(
    private readonly evalCase: EvalCase,
    private readonly deps: ChatDeps,
  ) {
    this.store = evalCase.store?.() ?? criarLojaDeTeste()
    this.speaker = { ...OWNER, ...evalCase.speaker }
    const brain = createBuddyBrain({
      model: deps.model,
      useCases: this.watched(this.store.useCases),
      confirmations: this.confirmations,
      ttlMs: CONFIRMATION_TTL_MS,
    })
    this.runtime = createAgentRuntime({
      brain: this.metered(brain),
      confirmations: this.confirmations,
      conversations: new InMemoryConversationStore(),
      peers: { resolve: async () => this.speaker },
    })
  }

  get usage(): ChatUsage {
    return this.consumption
  }

  wait(minutes: number): void {
    this.now = new Date(this.now.getTime() + minutes * 60_000)
  }

  check(description: string, hasPassed: boolean): void {
    if (!hasPassed) this.failedChecks.push(description)
  }

  async say(text: string): Promise<Turn> {
    if (this.sent >= this.evalCase.maxMessages) {
      throw new Error(`O caso passou de maxMessages (${this.evalCase.maxMessages}).`)
    }
    if (!this.deps.budget.canAfford(1)) throw new LimitReachedError()

    this.sent += 1
    this.wait(1)
    this.calls = []
    this.turnError = undefined
    this.isSettled = false
    const startedAt = performance.now()
    const reply = await this.withTimeout(
      processMessage(this.runtime, {
        text,
        requestId: `eval-${this.sent}`,
        now: this.now,
        sentAt: this.now,
        channel: 'whatsapp',
        peer: PEER,
      }),
    )
    /* `processMessage` troca o erro por uma frase de desculpa, que passaria por
       resposta do Buddy. */
    if (this.turnError !== undefined) throw this.turnError

    await confirmDelivery(this.runtime, this.speaker.companyId, reply, this.now)
    const proposal = await this.openProposal()
    const turn: Turn = {
      owner: text,
      reply: reply.text,
      kind: reply.kind,
      durationMs: Math.round(performance.now() - startedAt),
      calls: this.calls,
      ...(proposal === undefined ? {} : { proposal }),
    }
    this.turns.push(turn)
    return turn
  }

  private async openProposal(): Promise<Turn['proposal']> {
    const { companyId, userId } = this.speaker
    const key = chaveDaConversa({ channel: 'whatsapp', companyId, userId, peer: PEER })
    const open = await this.confirmations.getOpen(companyId, key, this.now)
    return open === undefined ? undefined : { toolId: open.toolId, args: open.args }
  }

  private async withTimeout<T>(turn: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        this.settle(undefined)
        reject(new ProviderFailureError({ code: 'timeout' }))
      }, this.deps.messageTimeoutMs)
    })
    try {
      return await Promise.race([turn, timeout])
    } finally {
      clearTimeout(timer)
    }
  }

  private metered(brain: BuddyBrain): BuddyBrain {
    return {
      conversar: async (input) => {
        try {
          const output = await brain.conversar(input)
          this.settle(output.usage)
          return output
        } catch (error) {
          this.settleFailure(error)
          throw error
        }
      },
    }
  }

  private settleFailure(error: unknown): void {
    const failure = providerFailureOf(error)
    const usage = error instanceof InterruptedTurnError ? error.usage : undefined
    /* Sem status HTTP, a chamada pode ter chegado e sido cobrada antes de cair. */
    const isLastCallUnknown = failure !== undefined && failure.httpStatus === undefined
    this.settle(
      usage === undefined
        ? undefined
        : { ...usage, isComplete: usage.isComplete && !isLastCallUnknown },
    )
    this.turnError =
      failure === undefined
        ? new BuddyCrashError(describeCrash(error))
        : new ProviderFailureError(failure)
  }

  /** Uma vez por turno: depois do tempo esgotado, a resposta ainda pode chegar. */
  private settle(usage: AiTurnUsage | undefined): void {
    if (this.isSettled) return
    this.isSettled = true
    const cost = this.deps.budget.settle(usage)
    this.consumption = {
      inputTokens: this.consumption.inputTokens + (usage?.inputTokens ?? 0),
      cachedInputTokens: this.consumption.cachedInputTokens + (usage?.cachedInputTokens ?? 0),
      outputTokens: this.consumption.outputTokens + (usage?.outputTokens ?? 0),
      costUsdMicros: this.consumption.costUsdMicros + cost,
      isCostComplete: this.consumption.isCostComplete && usage?.isComplete === true,
    }
  }

  private watched(useCases: AgentUseCases): AgentUseCases {
    return new Proxy(useCases, {
      get: (target, name, receiver) => {
        const original: unknown = Reflect.get(target, name, receiver)
        if (typeof original !== 'function') return original
        return (...args: unknown[]) => {
          this.calls.push(String(name))
          return original.apply(target, args) as unknown
        }
      },
    })
  }
}

/** Só o tipo e o status: a mensagem pode citar o pedido inteiro. */
function describeCrash(error: unknown): string {
  const root = causeChain(error).at(-1)
  const status = causeChain(error).find((e) => typeof e.statusCode === 'number')?.statusCode
  const name = typeof root?.name === 'string' ? root.name : 'erro desconhecido'
  return `O turno do Buddy quebrou (${name}${status === undefined ? '' : `, HTTP ${String(status)}`}).`
}
