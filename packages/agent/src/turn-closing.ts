import type { ConfirmationOutcome, DecidedConfirmation, PendingConfirmation } from '@na-regua/core'
import type { ColetorDoTurno } from './tools/shared.js'

/**
 * O que dizer quando o modelo não pode ser quem diz — NR-427.
 *
 * O modelo pode cair depois de gravar, e aí só o código sabe o que aconteceu.
 * As frases saem do resultado da gravação e nunca pedem para repetir um pedido
 * que entrou, ou que pode ter entrado: seria uma segunda venda.
 */

/** Falha inesperada (modelo ou banco fora) com a CERTEZA de que nada foi gravado. */
export const FRASE_DE_FALHA = 'Opa, não consegui responder agora. Tenta de novo em instantes?'

export type TurnClosing = {
  readonly text: string
  /** A proposta que o texto mostra, à espera do aceite. */
  readonly proposal?: { readonly id: string }
}

/**
 * O fecho do turno feito só do que as ferramentas fizeram; nada feito, nada a dizer.
 *
 * `lastAccepted` só vem quando ela repete o aceite: aí a resposta é o que já
 * aconteceu, mesmo que o modelo não tenha feito nada.
 */
export function closeTurn(
  collector: ColetorDoTurno,
  pending: PendingConfirmation | undefined,
  lastAccepted?: DecidedConfirmation,
): TurnClosing | undefined {
  const proposal = proposalToShow(collector, pending)
  const isShownAgain = proposal !== undefined && proposal.id === pending?.id
  const sentences = [
    ...whatWasDecided(collector, pending),
    ...(proposal === undefined ? [] : [askToConfirm(proposal.summary, isShownAgain)]),
  ]
  if (sentences.length === 0) {
    return lastAccepted === undefined ? undefined : { text: describeDecided(lastAccepted) }
  }
  return {
    text: sentences.join('\n\n'),
    ...(proposal === undefined ? {} : { proposal: { id: proposal.id } }),
  }
}

/** Só estes casos trocam o texto de um modelo que respondeu: aqui ele não decide. */
export function mustUseClosing(collector: ColetorDoTurno): boolean {
  if (collector.pendingOutcome === 'failed') return true
  if (collector.propostaNova !== undefined) return false
  return collector.alreadyDecided !== undefined || isAnswerToUnseen(collector)
}

function isAnswerToUnseen(collector: ColetorDoTurno): boolean {
  return collector.hasAnsweredUnseen && !collector.decidiuPendente
}

function proposalToShow(
  collector: ColetorDoTurno,
  pending: PendingConfirmation | undefined,
): { readonly id: string; readonly summary: string } | undefined {
  if (collector.propostaNova !== undefined) return collector.propostaNova
  return isAnswerToUnseen(collector) ? pending : undefined
}

function whatWasDecided(
  collector: ColetorDoTurno,
  pending: PendingConfirmation | undefined,
): readonly string[] {
  if (collector.pendingOutcome === 'failed') {
    return [
      `Deu erro na hora de gravar este pedido: ${pending?.summary ?? 'o que você confirmou'}. ` +
        'Não sei dizer se ele entrou. Confira antes de pedir outra vez.',
    ]
  }
  if (collector.outcome !== undefined) return [describeOutcome(collector.outcome)]
  if (collector.alreadyDecided !== undefined) return [describeDecided(collector.alreadyDecided)]
  return []
}

function describeOutcome({ status, facts }: ConfirmationOutcome): string {
  switch (status) {
    case 'recorded':
      return `Pronto, ficou registrado: ${facts.join('; ')}. Não precisa pedir outra vez.`
    case 'not_recorded':
      return `Nada foi gravado. ${asSentence(facts.join('; '))}`
    case 'declined':
      return 'Certo, cancelei. Nada foi gravado.'
  }
}

/** A resposta a uma proposta que não está mais aberta. */
export function describeDecided({ decision, outcome, summary }: DecidedConfirmation): string {
  if (decision === 'expired') {
    return 'Essa proposta venceu sem confirmação, e nada foi gravado. Se ainda quiser, peça outra vez.'
  }
  if (decision === 'rejected') return CLOSED_PROPOSAL
  if (outcome?.status === 'recorded') {
    return `Esse pedido já ficou registrado: ${outcome.facts.join('; ')}. Não precisa pedir outra vez.`
  }
  if (outcome?.status === 'not_recorded') {
    return `Esse pedido não foi gravado. ${asSentence(outcome.facts.join('; '))}`
  }
  return (
    `Você já confirmou este pedido: ${summary}. ` +
    'Não sei dizer se ele terminou de gravar. Confira antes de pedir outra vez.'
  )
}

export const CLOSED_PROPOSAL = 'Essa proposta não está mais aberta, e nada foi gravado agora.'

export function askToConfirm(summary: string, isShownAgain = false): string {
  const opening = isShownAgain ? 'Antes de gravar, confira a proposta' : 'Falta confirmar'
  return `${opening}: ${summary}. Posso confirmar?`
}

/** Aplicativo antigo: o toque não diz a proposta, e há mais de uma com botões na tela. */
export function askWhichProposal(summary: string): string {
  return (
    'Há mais de uma proposta nesta conversa, e não sei a qual esse toque responde. Nada foi gravado. ' +
    `A que está aberta é: ${summary}. Para gravar essa, escreva: pode gravar`
  )
}

function asSentence(text: string): string {
  const start = `${text.charAt(0).toUpperCase()}${text.slice(1)}`
  return /[.!?]$/.test(start) ? start : `${start}.`
}

const DATE_TIME = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})/g
const DATE = /\b(\d{4})-(\d{2})-(\d{2})\b/g

/** Os fatos vêm como o modelo os lê, com data ISO; aqui ninguém os reescreve. */
export function readable(text: string, timeZone: string): string {
  const dateTime = new Intl.DateTimeFormat('pt-BR', {
    timeZone,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
  return text
    .replace(DATE_TIME, (instant) => dateTime.format(new Date(instant)).replace(', ', ' às '))
    .replace(DATE, '$3/$2/$1')
}
