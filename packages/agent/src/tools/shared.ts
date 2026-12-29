import { RequestContext } from '@mastra/core/request-context'
import {
  isAppError,
  type ConfirmationOutcome,
  type DecidedConfirmation,
  type ExecutionContext,
  type PendingConfirmation,
} from '@na-regua/core'
import type {
  EntidadeDaConversa,
  IntencaoEmAndamento,
  ResumoDeEntidades,
  SnapshotDeTurno,
} from '../conversation-context.js'
import { errorCode } from '../error-code.js'
import { amountsIn } from '../proposal-amounts.js'
import type { ReportAgentFailure } from '../report-failure.js'
import { erroHumano, type Recusado } from '../views.js'

/** Chave única no `RequestContext`. O estado do turno nunca vai ao prompt. */
export const CHAVE_DO_TURNO = 'buddy.turno'

/**
 * O que uma mensagem sabe enquanto o agente raciocina.
 *
 * `execucao` vem do peer ou da sessão, resolvido por `processMessage`. Nenhuma
 * tool aceita empresa, usuário ou papel como argumento do modelo.
 */
export type EstadoDoTurno = {
  readonly execucao: ExecutionContext
  /** Mensagem atual da dona, já juntada pela rajada. Usada pela trava do aceite. */
  readonly textoDaDona: string
  readonly resumo: ResumoDeEntidades
  readonly pendente?: PendingConfirmation
  /**
   * A pendente chegou à dona antes de ela responder. Ausente = não se sabe, e o
   * aceite não vale — NR-427.
   */
  readonly hasSeenPending?: boolean
  /** Sem pendente aberta: a última que ela aceitou, para quem repete o "pode". */
  readonly lastAccepted?: DecidedConfirmation
  readonly coletor: ColetorDoTurno
  readonly conversationKey: string
  readonly ttlMs: number
  /** Fuso da loja: nenhuma hora sai das tools em UTC. */
  readonly timeZone: string
}

/** Acumula o que o turno tocou, para o snapshot e para a resposta. */
export class ColetorDoTurno {
  private readonly entidades = new Map<string, EntidadeDaConversa>()
  intencao: IntencaoEmAndamento | undefined
  propostaNova: { readonly id: string; readonly summary: string } | undefined
  /** `accept_proposal` ou `cancel_proposal` decidiu a pendente neste turno. */
  decidiuPendente = false
  /** O que aconteceu com a pendente. `failed` = a gravação começou e não terminou. */
  pendingOutcome: 'failed' | 'refused' | 'recorded' | 'declined' | undefined
  /** A dona corrigiu ou ressalvou a pendente, em vez de aceitar ou recusar. */
  wasCorrected = false
  /** Como terminou o aceite ou o cancelamento deste turno, já para a dona ler. */
  outcome: ConfirmationOutcome | undefined
  /** Ela aceitou de novo o que já estava decidido. */
  alreadyDecided: DecidedConfirmation | undefined
  /** Ela aceitou uma proposta que ainda não tinha chegado: nada foi gravado. */
  hasAnsweredUnseen = false
  /** Em centavos, todo valor que alguma ferramenta devolveu neste turno. */
  readonly seenAmounts = new Set<number>()

  noteAmounts(toolResult: unknown): void {
    for (const cents of amountsIn(JSON.stringify(toolResult) ?? '')) this.seenAmounts.add(cents)
  }

  registrar(...entidades: readonly EntidadeDaConversa[]): void {
    for (const e of entidades) {
      if (e.rotulo.trim() === '' || e.ref === '') continue
      const chave = `${e.tipo}:${e.ref}`
      this.entidades.delete(chave)
      this.entidades.set(chave, e)
    }
  }

  snapshot(): SnapshotDeTurno {
    return {
      v: 2,
      entidades: [...this.entidades.values()],
      ...(this.intencao === undefined ? {} : { intencao: this.intencao }),
      ...(this.propostaNova === undefined ? {} : { propostaId: this.propostaNova.id }),
    }
  }
}

export function contextoDoTurno(estado: EstadoDoTurno): RequestContext {
  const rc = new RequestContext()
  rc.setRaw(CHAVE_DO_TURNO, estado)
  return rc
}

type ComRequestContext = { readonly requestContext?: { getRaw(chave: string): unknown } }

export function turnoDe(context: unknown): EstadoDoTurno {
  const estado = (context as ComRequestContext | undefined)?.requestContext?.getRaw(CHAVE_DO_TURNO)
  if (estado === undefined) {
    throw new Error('Tool do Buddy chamada fora de um turno: falta o estado no RequestContext.')
  }
  return estado as EstadoDoTurno
}

/** O modelo manda `null` em opcional, inclusive aninhado; o schema espera ausência. */
export function semNulos(valor: unknown): unknown {
  if (Array.isArray(valor)) return valor.map(semNulos)
  if (typeof valor !== 'object' || valor === null) return valor
  const limpo: Record<string, unknown> = {}
  for (const [chave, v] of Object.entries(valor)) {
    if (v === null) continue
    limpo[chave] = semNulos(v)
  }
  return limpo
}

/** `AppError` vira recusa humana; outra exceção sobe para `comFalhaSemDetalhe`. */
export async function emErroHumano<T>(fn: () => Promise<T>): Promise<T | Recusado> {
  try {
    return await fn()
  } catch (erro) {
    if (isAppError(erro)) return erroHumano(erro)
    throw erro
  }
}

/** O que o modelo lê quando uma ferramenta quebra. Não afirma que nada foi gravado. */
export const FALHA_DA_FERRAMENTA =
  'A ferramenta falhou por um erro interno. Diga que não conseguiu fazer isso agora e sugira tentar de novo em instantes.'

type FerramentaExecutavel = { execute?: (...args: never[]) => Promise<unknown> }

/**
 * A costura por onde passam TODAS as ferramentas do Buddy — RNF-034.
 *
 * O Mastra devolve ao modelo a mensagem da exceção de uma ferramenta, e a do
 * Postgres pode citar valores da linha. Aqui ela vira uma frase fixa. Continua
 * sendo exceção de propósito: é o que marca o resultado como `error-*`, e é por
 * ele que o turno termina como `failed` (`TurnUsageCollector`).
 */
export function comFalhaSemDetalhe<T extends Record<string, FerramentaExecutavel>>(
  ferramentas: T,
  reportFailure?: ReportAgentFailure,
): T {
  for (const [id, ferramenta] of Object.entries(ferramentas)) {
    const original = ferramenta.execute
    if (original === undefined) continue
    ferramenta.execute = async (...args) => {
      try {
        const result = await original(...args)
        estadoDoTurno(args[1])?.coletor.noteAmounts(result)
        return result
      } catch (erro) {
        console.error(
          `Falha na ferramenta ferramenta=${id} ${idsDoTurno(args[1])} codigo=${errorCode(erro)}`,
        )
        notifyFailure(reportFailure, id, erro, args[1])
        throw new Error(FALHA_DA_FERRAMENTA)
      }
    }
  }
  return ferramentas
}

/** No aceite, vai a ferramenta da proposta aceita: e ela que diz O QUE nao gravou. */
function notifyFailure(
  reportFailure: ReportAgentFailure | undefined,
  id: string,
  error: unknown,
  context: unknown,
): void {
  const turno = estadoDoTurno(context)
  const aceita = id === 'accept_proposal' ? turno?.pendente?.toolId : undefined
  try {
    reportFailure?.(error, turno?.execucao, aceita ?? id)
  } catch {
    /* Quem avisa o time nao pode mudar o que a dona recebe. */
  }
}

/** Sem `turnoDe`: a falha pode ser justamente a falta do turno no contexto. */
function estadoDoTurno(context: unknown): EstadoDoTurno | undefined {
  return (context as ComRequestContext | undefined)?.requestContext?.getRaw(CHAVE_DO_TURNO) as
    EstadoDoTurno | undefined
}

function idsDoTurno(context: unknown): string {
  const execucao = estadoDoTurno(context)?.execucao
  return `companyId=${execucao?.companyId} requestId=${execucao?.requestId}`
}
