/**
 * A resposta do Buddy que o WhatsApp nao aceitou na hora — NR-442, TRI-006.
 *
 * Guarda ONDE o texto esta, e nunca o texto: ele ja fica na conversa, com o expurgo
 * de 30 dias (ADR-0016). Apagada a conversa, a resposta deixa de existir aqui tambem.
 */
export type PendingReplyStore = {
  /** Texto que nao entrou na conversa (uma frase fixa) nao tem o que guardar. */
  save(companyId: string, reply: PendingReplyReference): Promise<void>
  find(companyId: string, messageId: string): Promise<PendingReply | undefined>
}

type Progress = {
  /** As mensagens dela que a resposta atende, na ordem em que chegaram. */
  readonly messageIds: readonly string[]
  /** A hora do turno, com que a conversa grava a resposta. */
  readonly turnAt: Date
  readonly confirmationId?: string | undefined
  /** Quantos baloes ela ja recebeu. */
  readonly sentParts: number
}

export type PendingReplyReference = Progress & { readonly conversationKey: string }

export type PendingReply = Progress & {
  readonly text: string
  /** A conversa seguiu depois desta resposta. */
  readonly isSuperseded: boolean
  /** Ela leu a proposta por outra mensagem, mesmo que ja a tenha decidido. */
  readonly wasProposalShown: boolean
}
