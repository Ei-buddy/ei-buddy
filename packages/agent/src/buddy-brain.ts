import { Agent } from '@mastra/core/agent'
import type { Processor } from '@mastra/core/processors'
import type {
  AiTurnOutcome,
  AiTurnUsage,
  ConfirmationStore,
  ExecutionContext,
  DecidedConfirmation,
  PendingConfirmation,
  UsageRecorder,
} from '@na-regua/core'
import type { AgentUseCases } from './catalog.js'
import {
  resumoComoTexto,
  type ResumoDeEntidades,
  type SnapshotDeTurno,
} from './conversation-context.js'
import { instrucoes } from './instructions.js'
import { contradictsProposal } from './proposal-amounts.js'
import type { ReportAgentFailure } from './report-failure.js'
import {
  limparTermosTecnicos,
  processadorSemTermoTecnico,
  termosDasFerramentas,
  TEXTO_SEM_RESPOSTA_LIMPA,
} from './technical-terms.js'
import { ferramentasDeAceite, TOOLS_DE_ACEITE } from './tools/acceptance-tools.js'
import { ferramentasDeProposta } from './tools/proposal-tools.js'
import { ferramentasDeLeitura } from './tools/read-tools.js'
import { ferramentasDeRecusa } from './tools/refusal-tools.js'
import {
  ColetorDoTurno,
  comFalhaSemDetalhe,
  contextoDoTurno,
  turnoDe,
  type EstadoDoTurno,
} from './tools/shared.js'
import { closeTurn, mustUseClosing, type TurnClosing } from './turn-closing.js'
import { InterruptedTurnError, modelName, TurnUsageCollector } from './turn-usage.js'

/** No máximo 5 etapas de modelo por mensagem (FR-036). */
export const MAXIMO_DE_ETAPAS = 5

export type ConversarInput = {
  readonly execucao: ExecutionContext
  readonly conversationKey: string
  readonly texto: string
  /** 0..12 mensagens da conversa ativa, em ordem. */
  readonly janela: readonly {
    readonly role: 'user' | 'assistant' | 'system'
    readonly body: string
  }[]
  readonly resumo: ResumoDeEntidades
  readonly pendente?: PendingConfirmation
  /** A pendente chegou antes desta mensagem. Ausente = não se sabe: não grava. */
  readonly hasSeenPending?: boolean
  /** Sem pendente e com um aceite repetido: a última que ela aceitou. */
  readonly lastAccepted?: DecidedConfirmation
  /** Fatos que o laço quer que o modelo saiba neste turno (ex.: proposta venceu). */
  readonly avisos?: readonly string[]
  /** AAAA-MM-DD no fuso da loja. */
  readonly hoje: string
  /** Fuso da loja, para as horas que as tools devolvem. */
  readonly timeZone: string
  readonly userName?: string
  readonly companyName?: string
}

export type ConversarSaida = {
  readonly texto: string
  readonly snapshot: SnapshotDeTurno
  readonly propostaNova?: { readonly id: string }
  /** O que dizer no lugar de `texto`: aqui o código sabe, e o modelo não. */
  readonly closing?: TurnClosing
  /** A pendente foi aceita ou cancelada por tool neste turno. */
  readonly decidiuPendente?: boolean
  /** Soma de todas as chamadas ao modelo neste turno. */
  readonly usage: AiTurnUsage
  readonly outcome: AiTurnOutcome
}

export type BuddyBrain = {
  /** Falha no meio do turno sobe como `InterruptedTurnError`, com o já consumido. */
  conversar(input: ConversarInput): Promise<ConversarSaida>
}

type ModeloDoAgente = ConstructorParameters<typeof Agent>[0]['model']

export type CreateBuddyBrainOptions = {
  /** String do registro do Mastra (`openai/gpt-5.4-mini`) ou modelo dublê nos testes. */
  readonly model: ModeloDoAgente
  readonly useCases: AgentUseCases
  readonly confirmations: ConfirmationStore
  readonly ttlMs: number
  readonly reportFailure?: ReportAgentFailure
  /** Conta a proposta aceita e a recusada — FR-029. */
  readonly usage?: UsageRecorder
}

const PEDE_CONFIRMACAO =
  /\b(pode|posso) (confirmar|registrar|gravar|lançar|lancar|fechar|cadastrar|seguir)\b|\bconfirm[ao]\?|\bme confirma\b|\bconfirma se\b|\bpreciso.{0,20}confirm|\bé isso\b|\bquer que eu (siga|registre|lance|feche|grave)\b/i

const FEEDBACK_SEM_PROPOSTA =
  'Você pediu confirmação sem chamar a ferramenta da proposta, e nada foi proposto. ' +
  'Chame agora a ferramenta do pedido (por exemplo, create_sale) com o que foi dito; ' +
  'ela devolve a proposta ou o que falta.'

const FEEDBACK_SEM_TEXTO =
  'Você terminou sem responder nada. Responda agora ou chame a ferramenta do pedido.'

/**
 * Etapa final que não serve à dona: vazia, ou "pode confirmar?" sem proposta
 * (o "pode" dela ficaria sem nada para aceitar). Uma nova tentativa pedida ao
 * modelo, como no termo técnico.
 */
function processadorDeRespostaUtil(): {
  readonly id: string
  readonly processOutputStep: NonNullable<Processor['processOutputStep']>
} {
  return {
    id: 'resposta-util',
    processOutputStep: async ({
      text,
      finishReason,
      toolCalls,
      abort,
      retryCount,
      messages,
      requestContext,
    }) => {
      /* Sem motivo de término, a chamada nem terminou: o provedor recusou ou caiu.
         Não há resposta vazia para corrigir, e outra só repetiria a falha — TRI-007. */
      if (finishReason === undefined || finishReason === 'error') return messages
      if (retryCount > 0 || (toolCalls?.length ?? 0) > 0) return messages
      if (text === undefined || text.trim() === '')
        return abort(FEEDBACK_SEM_TEXTO, { retry: true })
      if (!PEDE_CONFIRMACAO.test(text)) return messages
      const turno = turnoDe({ requestContext })
      if (turno.pendente === undefined && turno.coletor.propostaNova === undefined) {
        abort(FEEDBACK_SEM_PROPOSTA, { retry: true })
      }
      return messages
    },
  }
}

/** O modelo às vezes devolve a mesma resposta duas vezes coladas. */
function semRepeticao(texto: string): string {
  const metade = texto.length / 2
  if (!Number.isInteger(metade)) return texto
  const primeira = texto.slice(0, metade)
  return primeira === texto.slice(metade) ? primeira.trim() : texto
}

/** A ordem é a de `AI_TURN_OUTCOMES`: o primeiro que valer. */
function outcomeOf(coletor: ColetorDoTurno, hasFailed: boolean): AiTurnOutcome {
  if (hasFailed || coletor.pendingOutcome === 'failed') return 'failed'
  if (coletor.pendingOutcome === 'recorded') return 'recorded'
  if (coletor.wasCorrected) return 'corrected'
  if (coletor.propostaNova !== undefined) return 'proposed'
  if (coletor.pendingOutcome === 'declined') return 'declined'
  return 'answered'
}

function primeiroNome(nomeCompleto: string): string | undefined {
  const token = nomeCompleto.trim().split(/\s+/)[0]
  return token === undefined || token === '' ? undefined : token
}

function linhasDeIdentidade(input: ConversarInput): readonly string[] {
  const nome = input.userName === undefined ? undefined : primeiroNome(input.userName)
  const empresa = input.companyName?.trim()
  const linhas = [
    ...(nome === undefined ? [] : [`Quem fala com você: ${nome}.`]),
    ...(empresa === undefined || empresa === '' ? [] : [`Empresa: ${empresa}.`]),
  ]
  if (linhas.length === 0) return []
  return [
    ...linhas,
    'Quem fala não é cliente: use clientes e produtos só do contexto e das ferramentas.',
  ]
}

function textoDaPendente(fatos: string): string {
  return (
    `Há uma proposta aguardando confirmação: ${fatos}. ` +
    'Se concordar, chame accept_proposal. Se corrigir algum dado, chame de novo a ferramenta da proposta com o dado corrigido. ' +
    'Se recusar, chame cancel_proposal. Se mudar de assunto, responda o novo assunto.'
  )
}

/**
 * O agente do Buddy — um `Agent` Mastra de várias etapas (ADR-0010).
 *
 * As consultas rodam dentro do laço e o modelo redige a resposta a partir do
 * resultado. O estado do turno (empresa, texto da dona, pendente) viaja no
 * `RequestContext`, que não entra no prompt.
 */
export function createBuddyBrain(opcoes: CreateBuddyBrainOptions): BuddyBrain {
  const tools = comFalhaSemDetalhe(
    {
      ...ferramentasDeLeitura(opcoes.useCases),
      ...ferramentasDeProposta(opcoes.useCases, opcoes.confirmations),
      ...ferramentasDeAceite(opcoes.useCases, opcoes.confirmations, opcoes.usage),
      ...ferramentasDeRecusa(),
    },
    opcoes.reportFailure,
  )

  const proibidos = termosDasFerramentas(tools)
  const semAceite = Object.keys(tools).filter(
    (id) => !(TOOLS_DE_ACEITE as readonly string[]).includes(id),
  )

  /** O aceite repetido passa pela mesma ferramenta, que diz o que já foi gravado. */
  const activeToolsFor = ({ pendente, lastAccepted }: ConversarInput) => {
    if (pendente !== undefined) return {}
    if (lastAccepted === undefined) return { activeTools: semAceite }
    return { activeTools: [...semAceite, 'accept_proposal'] }
  }

  const agent = new Agent({
    id: 'buddy',
    name: 'Buddy',
    instructions: instrucoes(),
    model: opcoes.model,
    tools,
    outputProcessors: [processadorSemTermoTecnico(proibidos), processadorDeRespostaUtil()],
  })

  const model = modelName(opcoes.model)

  return {
    async conversar(input) {
      const coletor = new ColetorDoTurno()
      const consumption = new TurnUsageCollector(model)
      const estado: EstadoDoTurno = {
        execucao: input.execucao,
        textoDaDona: input.texto,
        resumo: input.resumo,
        ...(input.pendente === undefined ? {} : { pendente: input.pendente }),
        ...(input.hasSeenPending === undefined ? {} : { hasSeenPending: input.hasSeenPending }),
        ...(input.lastAccepted === undefined ? {} : { lastAccepted: input.lastAccepted }),
        coletor,
        conversationKey: input.conversationKey,
        ttlMs: opcoes.ttlMs,
        timeZone: input.timeZone,
      }

      const mensagens = [
        ...input.janela.map((m) => ({ role: m.role, content: m.body })),
        { role: 'user' as const, content: input.texto },
      ]
      const sistema = [
        `Hoje é ${input.hoje}.`,
        ...linhasDeIdentidade(input),
        resumoComoTexto(input.resumo),
        ...(input.pendente === undefined ? [] : [textoDaPendente(input.pendente.summary)]),
        ...(input.avisos ?? []),
      ].filter((s) => s !== '')

      const generation = agent.generate(mensagens as never, {
        onStepFinish: (step) => consumption.add(step),
        maxSteps: MAXIMO_DE_ETAPAS,
        maxProcessorRetries: 1,
        requestContext: contextoDoTurno(estado),
        system: sistema,
        ...activeToolsFor(input),
        /* A última etapa sai sem tool: o modelo diz o que entendeu e pergunta
           como seguir, em vez de travar ou de pedir uma sexta chamada (FR-036). */
        prepareStep: async ({ stepNumber }: { readonly stepNumber: number }) =>
          stepNumber >= MAXIMO_DE_ETAPAS - 1
            ? { toolChoice: 'none' as const, activeTools: [] }
            : undefined,
      })
      const result = await generation.catch((cause: unknown) => {
        const closing = closeTurn(coletor, input.pendente, input.lastAccepted)
        throw new InterruptedTurnError(
          consumption.total(),
          cause,
          closing === undefined ? undefined : { closing, snapshot: coletor.snapshot() },
        )
      })

      const texto = limparTermosTecnicos(semRepeticao(result.text.trim()), proibidos)

      const { propostaNova } = coletor
      const hasOtherAmounts =
        propostaNova !== undefined &&
        contradictsProposal(texto, propostaNova.summary, coletor.seenAmounts)
      if (hasOtherAmounts) {
        console.warn(
          `Proposta escrita pelo codigo: o modelo disse outro valor companyId=${input.execucao.companyId} requestId=${input.execucao.requestId}`,
        )
      }

      const closing =
        texto === '' || hasOtherAmounts || mustUseClosing(coletor)
          ? closeTurn(coletor, input.pendente, input.lastAccepted)
          : undefined

      return {
        /* Mensagem vazia não chega ao WhatsApp; a dona ficaria sem resposta. */
        texto: texto === '' ? TEXTO_SEM_RESPOSTA_LIMPA : texto,
        snapshot: coletor.snapshot(),
        ...(propostaNova === undefined ? {} : { propostaNova }),
        ...(closing === undefined ? {} : { closing }),
        ...(coletor.decidiuPendente ? { decidiuPendente: true } : {}),
        usage: consumption.total(),
        outcome: outcomeOf(coletor, texto === '' || consumption.hasBrokenTool),
      }
    },
  }
}
