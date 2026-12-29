import {
  checkAiBudget,
  recordAiTurn,
  type AiTurnOutcome,
  type AiTurnUsage,
  type DecidedConfirmation,
  type ExecutionContext,
  type PendingConfirmation,
} from '@na-regua/core'
import type { AgentReply } from '@na-regua/contracts'
import { ehConcordanciaPura } from './acceptance-guard.js'
import type { ConversarInput } from './buddy-brain.js'
import { FRASE_PEDIDO_DE_TEXTO, TEXTO_TETO_IA } from './catalog.js'
import { montarResumoDeEntidades, RESUMO_VAZIO } from './conversation-context.js'
import { errorCode } from './error-code.js'
import { chaveDaConversa, diaIso } from './format.js'
import { recentDecisions, wasSeenBefore } from './proposal-delivery.js'
import {
  askToConfirm,
  askWhichProposal,
  CLOSED_PROPOSAL,
  describeDecided,
  FRASE_DE_FALHA,
  readable,
  type TurnClosing,
} from './turn-closing.js'
import { InterruptedTurnError } from './turn-usage.js'
import type { AgentRuntime, IncomingMessage, LinkedPeer } from './types.js'

export const CONFIRMATION_TTL_MS = 5 * 60_000

export { FRASE_DE_FALHA }

/**
 * O texto que o botão manda, no site e no app. Sem `confirmationId`, só a frase
 * exata separa o toque de um aplicativo antigo de um aceite digitado.
 */
const YES_BUTTON_TEXT = 'Sim, pode confirmar.'

/**
 * Borda do Buddy — identidade, janela, agente, turno.
 *
 * Quem raciocina é o `BuddyBrain`. Aqui só se resolve quem fala (peer ou
 * sessão, nunca o modelo), carrega o contexto da conversa, chama o agente e
 * grava o turno. Nada aqui grava dado de negócio.
 */
export async function processMessage(
  runtime: AgentRuntime,
  input: IncomingMessage,
): Promise<AgentReply> {
  const startedAt = performance.now()
  const identidade = await resolverContexto(runtime, input)
  if (identidade === undefined) {
    return { kind: 'ignored', text: '' }
  }
  const { ctx, ...rotulos } = identidade

  if (input.image !== undefined) {
    return { kind: 'answer', text: FRASE_PEDIDO_DE_TEXTO }
  }

  if (await isOverAiBudget(runtime, ctx)) {
    return { kind: 'answer', text: TEXTO_TETO_IA }
  }

  const conversationKey = chaveDaConversa({
    channel: ctx.channel,
    companyId: ctx.companyId,
    userId: ctx.userId,
    ...(input.peer === undefined ? {} : { peer: input.peer }),
  })

  const janela = await carregarJanela(runtime, ctx, conversationKey)
  const { pendente, avisos } = await pendenteDaConversa(runtime, ctx, conversationKey)

  const misdirected = await answerToAnotherProposal(runtime, ctx, input, conversationKey, pendente)
  if (misdirected !== undefined) {
    await gravarTurno(runtime, ctx, conversationKey, input.text, misdirected.text, undefined)
    return misdirected
  }

  const resumo = janela.length === 0 ? RESUMO_VAZIO : montarResumoDeEntidades(janela)
  const lastAccepted =
    pendente === undefined && ehConcordanciaPura(input.text, resumo)
      ? await lastAcceptedOf(runtime, ctx, conversationKey)
      : undefined
  const facts = [...avisos, ...(lastAccepted === undefined ? [] : [repeatedNotice(lastAccepted)])]
  const entrada: ConversarInput = {
    execucao: ctx,
    conversationKey,
    texto: input.text,
    janela: janela.map((m) => ({ role: m.role, body: m.body })),
    resumo,
    hoje: diaIso(ctx.now, runtime.timeZone),
    timeZone: runtime.timeZone,
    ...(pendente === undefined
      ? {}
      : { pendente, hasSeenPending: hasSeenProposal(pendente, input) }),
    ...(lastAccepted === undefined ? {} : { lastAccepted }),
    ...(facts.length === 0 ? {} : { avisos: facts }),
    ...rotulos,
  }

  let saida: Awaited<ReturnType<AgentRuntime['brain']['conversar']>>
  try {
    saida = await runtime.brain.conversar(entrada)
  } catch (erro) {
    /* Provedor fora, timeout, erro não tratado: a mensagem técnica não chega à
       dona. Sem corpo no log — RNF-034. */
    console.error(`Falha no agente companyId=${ctx.companyId} requestId=${ctx.requestId}`)
    runtime.reportFailure?.(erro, ctx)
    /* As etapas de antes da falha foram cobradas, e o turno conta na M5. */
    if (erro instanceof InterruptedTurnError) {
      recordTurnInBackground(runtime, ctx, erro.usage, 'failed', startedAt)
    }
    /* O aceite pode ter gravado antes da queda, e então é isso que se diz. */
    const progress = erro instanceof InterruptedTurnError ? erro.progress : undefined
    const reply = fixedReply(runtime, progress?.closing ?? { text: FRASE_DE_FALHA })
    await gravarTurno(runtime, ctx, conversationKey, input.text, reply.text, progress?.snapshot)
    return reply
  }

  recordTurnInBackground(runtime, ctx, saida.usage, saida.outcome, startedAt)

  /* Mudança de assunto: a dona respondeu outra coisa e o modelo nem aceitou,
     nem cancelou, nem refez a proposta. Ela não fica pendurada (FR-017). */
  if (
    pendente !== undefined &&
    saida.decidiuPendente !== true &&
    saida.propostaNova === undefined &&
    saida.closing?.proposal === undefined
  ) {
    await runtime.confirmations.resolve(ctx.companyId, pendente.id, 'rejected')
  }
  const reply =
    saida.closing === undefined
      ? replyWith(saida.texto, saida.propostaNova)
      : fixedReply(runtime, saida.closing)

  await gravarTurno(runtime, ctx, conversationKey, input.text, reply.text, saida.snapshot)
  return reply
}

function replyWith(text: string, proposal: { readonly id: string } | undefined): AgentReply {
  if (proposal === undefined) return { kind: 'answer', text }
  return { kind: 'confirmation', text, confirmationId: proposal.id }
}

/** Texto do código, e não do modelo: as datas ainda estão no formato do banco. */
function fixedReply(runtime: AgentRuntime, { text, proposal }: TurnClosing): AgentReply {
  return replyWith(readable(text, runtime.timeZone), proposal)
}

/**
 * O botão só existe em quem já mostrou a proposta. Para o texto digitado, a tela
 * diz o que mostra: a api sabe que respondeu, mas não que a resposta chegou, nem
 * que a página não foi recarregada — TRI-093. O resto depende da hora.
 */
function hasSeenProposal(pending: PendingConfirmation, input: IncomingMessage): boolean {
  if (input.confirmationId === pending.id) return true
  if (input.channel !== 'whatsapp' && input.visibleConfirmationId !== undefined) {
    return input.visibleConfirmationId === pending.id
  }
  const sentAt = input.sentAt ?? (input.channel === 'whatsapp' ? undefined : input.now)
  return wasSeenBefore(pending, sentAt)
}

/**
 * O toque num botão que não é o da proposta aberta: explica, e não grava.
 *
 * Não passa pelo modelo, que veria só um "sim" e aceitaria a que está aberta. A
 * aberta continua aberta: ninguém respondeu a ela.
 */
async function answerToAnotherProposal(
  runtime: AgentRuntime,
  ctx: ExecutionContext,
  input: IncomingMessage,
  conversationKey: string,
  pending: PendingConfirmation | undefined,
): Promise<AgentReply | undefined> {
  const { confirmationId, visibleConfirmationId } = input
  if (confirmationId === undefined) {
    const isOldButton = visibleConfirmationId === undefined && input.text.trim() === YES_BUTTON_TEXT
    if (pending === undefined || !isOldButton) return undefined
    const decided = await recentDecisions(runtime.confirmations, ctx, conversationKey)
    if (!decided.some(wasLeftUnanswered)) return undefined
    return fixedReply(runtime, { text: askWhichProposal(pending.summary) })
  }
  if (confirmationId === pending?.id) return undefined

  const decided = await recentDecisions(runtime.confirmations, ctx, conversationKey)
  const touched = decided.find(({ id }) => id === confirmationId)
  const explanation = touched === undefined ? CLOSED_PROPOSAL : describeDecided(touched)
  if (pending === undefined) return fixedReply(runtime, { text: explanation })
  return fixedReply(runtime, {
    text: `${explanation}\n\n${askToConfirm(pending.summary)}`,
    proposal: pending,
  })
}

/** Trocada ou vencida: num aplicativo antigo, os botões dela seguem na tela. */
function wasLeftUnanswered({ decision, outcome }: DecidedConfirmation): boolean {
  return decision !== 'accepted' && outcome === undefined
}

async function lastAcceptedOf(
  { confirmations }: AgentRuntime,
  ctx: ExecutionContext,
  conversationKey: string,
): Promise<DecidedConfirmation | undefined> {
  const [last] = await recentDecisions(confirmations, ctx, conversationKey)
  return last?.decision === 'accepted' ? last : undefined
}

function repeatedNotice(accepted: DecidedConfirmation): string {
  return (
    `${describeDecided(accepted)} ` +
    'Se ela estiver só repetindo o aceite, chame accept_proposal e diga isso; não proponha de novo.'
  )
}

/**
 * O teto protege a fatura, e não a loja: se o consumo não pode ser lido, a
 * conversa segue e a falha aparece no log. Bloquear faria uma falha do banco
 * dizer à dona que ela estourou um teto.
 */
async function isOverAiBudget(runtime: AgentRuntime, ctx: ExecutionContext): Promise<boolean> {
  if (runtime.aiBudget === undefined) return false
  try {
    const budget = await checkAiBudget(runtime.aiBudget, ctx)
    if (budget.unpricedTurns > 0) {
      console.warn(
        `Teto de IA sem ver todo o consumo companyId=${ctx.companyId} requestId=${ctx.requestId} turnosSemPreco=${budget.unpricedTurns}`,
      )
    }
    return budget.isExceeded
  } catch (erro) {
    console.error(
      `Falha ao ler o teto de IA companyId=${ctx.companyId} requestId=${ctx.requestId} codigo=${errorCode(erro)}`,
    )
    return false
  }
}

/**
 * Grava consumo e custo do turno sem esperar — FR-017.
 *
 * De propósito sem `await`: banco lento não pode segurar a resposta da dona, e
 * o pior caso é perder um registro de custo. O erro vai para o log só com o
 * código, porque a mensagem do Postgres pode citar valores da linha (RNF-034).
 */
function recordTurnInBackground(
  runtime: AgentRuntime,
  ctx: ExecutionContext,
  usage: AiTurnUsage,
  outcome: AiTurnOutcome,
  startedAt: number,
): void {
  const { aiTurns } = runtime
  if (aiTurns === undefined) return

  const durationMs = performance.now() - startedAt
  recordAiTurn({ aiTurns }, ctx, { usage, outcome, durationMs })
    .then((costUsdMicros) => {
      if (costUsdMicros !== null) return
      console.warn(
        `Turno sem preco companyId=${ctx.companyId} requestId=${ctx.requestId} modelo=${usage.model}`,
      )
    })
    .catch((erro: unknown) => {
      console.error(
        `Falha ao gravar custo do turno companyId=${ctx.companyId} requestId=${ctx.requestId} codigo=${errorCode(erro)}`,
      )
    })
}

/** A pendente aberta da conversa; vencida vira aviso e não é oferecida ao aceite. */
async function pendenteDaConversa(
  runtime: AgentRuntime,
  ctx: ExecutionContext,
  conversationKey: string,
): Promise<{ readonly pendente?: PendingConfirmation; readonly avisos: readonly string[] }> {
  const aberta = await runtime.confirmations.getOpen(ctx.companyId, conversationKey, ctx.now)
  if (aberta === undefined) return { avisos: [] }
  if (aberta.expiresAt.getTime() > ctx.now.getTime()) return { pendente: aberta, avisos: [] }

  await runtime.confirmations.resolve(ctx.companyId, aberta.id, 'expired')
  return {
    avisos: [
      `A proposta anterior (${aberta.summary}) venceu sem confirmação e nada foi gravado. ` +
        'Se responderem a ela agora, diga que venceu e ofereça refazer.',
    ],
  }
}

async function carregarJanela(
  runtime: AgentRuntime,
  ctx: ExecutionContext,
  conversationKey: string,
) {
  if (runtime.conversations === undefined) return []
  /* Sem options.window — default 12 no store. MUST NOT aumentar o recorte. */
  const ativo = await runtime.conversations.loadActive(ctx.companyId, conversationKey, ctx.now)
  /* Idle: o trecho ocioso não vai ao modelo, e o resumo zera junto. */
  if (ativo === undefined || ativo.idle) return []
  return ativo.messages
}

async function gravarTurno(
  runtime: AgentRuntime,
  ctx: ExecutionContext,
  conversationKey: string,
  userBody: string,
  assistantBody: string,
  toolCalls: unknown,
): Promise<void> {
  if (runtime.conversations === undefined || assistantBody.trim() === '') return
  try {
    await runtime.conversations.append(ctx.companyId, {
      conversationKey,
      userBody,
      assistantBody,
      at: ctx.now,
      toolCalls,
    })
  } catch {
    /* Falha de append não desfaz o que já foi feito. Sem body — RNF-034. */
    console.error(
      `Falha ao gravar turno da conversa companyId=${ctx.companyId} requestId=${ctx.requestId}`,
    )
  }
}

type IdentidadeResolvida = {
  readonly ctx: ExecutionContext
  readonly userName?: string
  readonly companyName?: string
}

function rotulosDe(fonte: { readonly userName?: string; readonly companyName?: string }): {
  readonly userName?: string
  readonly companyName?: string
} {
  const userName = fonte.userName?.trim()
  const companyName = fonte.companyName?.trim()
  return {
    ...(userName === undefined || userName === '' ? {} : { userName }),
    ...(companyName === undefined || companyName === '' ? {} : { companyName }),
  }
}

async function resolverContexto(
  runtime: AgentRuntime,
  input: IncomingMessage,
): Promise<IdentidadeResolvida | undefined> {
  if (input.channel === 'whatsapp') {
    const peer = input.peer
    if (peer === undefined || peer === '' || runtime.peers === undefined) {
      return undefined
    }
    const ligado = await runtime.peers.resolve(peer)
    if (ligado === null) return undefined
    return { ctx: contextoDoPeer(ligado, input), ...rotulosDe(ligado) }
  }

  if (input.ctx === undefined) return undefined
  return {
    ctx: {
      ...input.ctx,
      now: input.now,
      requestId: input.requestId,
      channel: input.channel,
    },
    ...rotulosDe(input),
  }
}

function contextoDoPeer(ligado: LinkedPeer, input: IncomingMessage): ExecutionContext {
  return {
    companyId: ligado.companyId,
    userId: ligado.userId,
    role: ligado.role,
    channel: 'whatsapp',
    requestId: input.requestId,
    now: input.now,
    /* Loja restrita so le — RF-117: o assistente tambem nao lanca. */
    ...(ligado.subscriptionStatus === undefined
      ? {}
      : { subscriptionStatus: ligado.subscriptionStatus }),
  }
}
