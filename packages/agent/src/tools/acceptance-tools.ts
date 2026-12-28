import { createTool } from '@mastra/core/tools'
import type { ConfirmationOutcome, ConfirmationStore, UsageRecorder } from '@na-regua/core'
import { z } from 'zod'
import { ehConcordanciaPura } from '../acceptance-guard.js'
import type { AgentUseCases } from '../catalog.js'
import { errorCode } from '../error-code.js'
import { recentDecisions } from '../proposal-delivery.js'
import { describeDecided } from '../turn-closing.js'
import type { Recusado } from '../views.js'
import {
  definicoesDeProposta,
  type ArgsGuardados,
  type ResultadoDaExecucao,
} from './proposal-tools.js'
import { emErroHumano, semNulos, turnoDe, type EstadoDoTurno } from './shared.js'

const semArgumentos = z.preprocess(semNulos, z.object({}).passthrough())

/**
 * Aceite e cancelamento da proposta pendente — FR-013 a FR-018.
 *
 * Só ficam disponíveis ao modelo quando há proposta pendente. A trava roda
 * antes de qualquer gravação; a gravação usa os `args` guardados na proposta
 * e a chave de idempotência derivada dela (`confirmation:{id}`).
 *
 * O desfecho fica no coletor e na proposta (NR-427): se o modelo cair ao
 * escrever a resposta, ou se ela se perder no caminho, ainda dá para dizer à
 * dona o que foi gravado.
 */
export function ferramentasDeAceite(
  casos: AgentUseCases,
  confirmations: ConfirmationStore,
  usage?: UsageRecorder,
) {
  const definicoes = new Map(definicoesDeProposta().map((d) => [d.id, d]))

  async function keepOutcome(
    turno: EstadoDoTurno,
    confirmationId: string,
    outcome: ConfirmationOutcome,
  ): Promise<void> {
    turno.coletor.outcome = outcome
    const { companyId, requestId } = turno.execucao
    try {
      await confirmations.recordOutcome(companyId, confirmationId, outcome)
    } catch (erro) {
      /* Já gravou: perder o registro do desfecho não pode virar "não gravei". */
      console.error(
        `Falha ao guardar o desfecho da proposta companyId=${companyId} requestId=${requestId} codigo=${errorCode(erro)}`,
      )
    }
  }

  /** Outra resposta decidiu antes desta, talvez no mesmo instante. */
  async function alreadyDecided(turno: EstadoDoTurno, confirmationId: string) {
    const decided = await recentDecisions(confirmations, turno.execucao, turno.conversationKey)
    const same = decided.find(({ id }) => id === confirmationId)
    if (same?.decision !== 'accepted') return { status: 'ja_decidida' }
    turno.coletor.alreadyDecided = same
    return { status: 'ja_decidida', orientacao: describeDecided(same) }
  }

  return {
    accept_proposal: createTool({
      id: 'accept_proposal',
      description:
        'Grava a proposta pendente. Chame só quando a dona concordar sem corrigir nada. ' +
        'Se ela corrigir algum dado, chame de novo a ferramenta da proposta com o dado corrigido.',
      inputSchema: semArgumentos,
      execute: async (_input, context) => {
        const turno = turnoDe(context)
        const pendente = turno.pendente
        if (pendente === undefined) return repeatedAcceptance(turno)
        if (turno.coletor.decidiuPendente) return { status: 'ja_decidida' }

        const ctx = turno.execucao
        if (pendente.expiresAt.getTime() <= ctx.now.getTime()) {
          await confirmations.resolve(ctx.companyId, pendente.id, 'expired')
          turno.coletor.decidiuPendente = true
          return { status: 'expirada' }
        }

        if (!ehConcordanciaPura(turno.textoDaDona, turno.resumo)) {
          turno.coletor.wasCorrected = true
          return {
            status: 'nao_e_aceite',
            orientacao:
              'A resposta trouxe um dado novo ou uma ressalva. Não grave: refaça a proposta com o dado corrigido, ou pergunte.',
          }
        }

        if (turno.hasSeenPending !== true) {
          turno.coletor.hasAnsweredUnseen = true
          return {
            status: 'proposta_nao_vista',
            orientacao:
              'Ela respondeu antes de a proposta chegar. Nada foi gravado: a proposta vai ser mostrada de novo agora.',
          }
        }

        const definicao = definicoes.get(pendente.toolId)
        if (definicao === undefined) return { status: 'sem_proposta' }

        /* Duas respostas ao mesmo tempo chegam as duas aqui: só uma grava. */
        const hasAccepted = await confirmations.resolve(ctx.companyId, pendente.id, 'accepted')
        turno.coletor.decidiuPendente = true
        if (!hasAccepted) return alreadyDecided(turno, pendente.id)
        turno.coletor.pendingOutcome = 'failed'
        usage?.record(ctx, 'proposal_accepted')

        let outcome: ConfirmationOutcome | undefined
        const resposta = await emErroHumano(async () => {
          const { hasNoEffect = false, ...resultado } = await definicao.executar(
            casos,
            { ...ctx, idempotencyKey: `confirmation:${pendente.id}` },
            pendente.args as ArgsGuardados,
            turno.timeZone,
          )
          turno.coletor.registrar(...(resultado.entidades ?? []))
          outcome = outcomeOf(resultado, hasNoEffect)

          /* Cadastro feito no meio de outro pedido: o pedido continua vivo e o
             modelo é orientado a retomá-lo neste mesmo turno (FR-030). */
          const intencao = turno.resumo.intencao
          if (
            resultado.status === 'gravado' &&
            intencao?.aguardando.startsWith('cadastro_') === true
          ) {
            turno.coletor.intencao = { ...intencao, aguardando: 'dados' }
            return {
              ...resultado,
              retomar:
                `Retome agora: ${intencao.descricao}. Já dito: ${JSON.stringify(intencao.jaDito)}. ` +
                `Chame agora ${intencao.acao} com esses dados (use o ref do que acabou de ser cadastrado); ` +
                'a própria ferramenta diz o que falta. Não responda antes de chamar.',
            }
          }
          return resultado
        })
        turno.coletor.pendingOutcome = resposta.status === 'gravado' ? 'recorded' : 'refused'
        await keepOutcome(turno, pendente.id, outcome ?? refusalOutcome(resposta))
        return resposta
      },
    }),

    cancel_proposal: createTool({
      id: 'cancel_proposal',
      description: 'Cancela a proposta pendente sem gravar. Use quando a dona recusar.',
      inputSchema: semArgumentos,
      execute: async (_input, context) => {
        const turno = turnoDe(context)
        const pendente = turno.pendente
        if (pendente === undefined) return { status: 'sem_proposta' }
        if (turno.coletor.decidiuPendente) return { status: 'ja_decidida' }
        const hasDeclined = await confirmations.resolve(
          turno.execucao.companyId,
          pendente.id,
          'rejected',
        )
        if (hasDeclined) usage?.record(turno.execucao, 'proposal_declined')
        turno.coletor.decidiuPendente = true
        if (!hasDeclined) return alreadyDecided(turno, pendente.id)
        turno.coletor.pendingOutcome = 'declined'
        await keepOutcome(turno, pendente.id, { status: 'declined', facts: [] })
        return { status: 'cancelada' }
      },
    }),
  }
}

/** Sem proposta aberta, um "pode" costuma ser de quem não recebeu a resposta. */
function repeatedAcceptance({ lastAccepted, coletor }: EstadoDoTurno) {
  if (lastAccepted === undefined) return { status: 'sem_proposta' }
  coletor.alreadyDecided = lastAccepted
  return { status: 'ja_decidida', orientacao: describeDecided(lastAccepted) }
}

function outcomeOf(
  { status, fatos, opcoes = [] }: ResultadoDaExecucao,
  hasNoEffect: boolean,
): ConfirmationOutcome {
  if (status === 'gravado' && !hasNoEffect) return { status: 'recorded', facts: fatos }
  const similar = opcoes.map(({ rotulo }) => rotulo).join(', ')
  return {
    status: 'not_recorded',
    facts: similar === '' ? fatos : [...fatos, `parecidos: ${similar}`],
  }
}

/** `AppError` sai do caso de uso antes de a transação fechar: nada foi gravado. */
function refusalOutcome(resposta: { readonly status: string } | Recusado): ConfirmationOutcome {
  return {
    status: 'not_recorded',
    facts: 'mensagem' in resposta ? [resposta.mensagem] : [],
  }
}

export const TOOLS_DE_ACEITE = ['accept_proposal', 'cancel_proposal'] as const
