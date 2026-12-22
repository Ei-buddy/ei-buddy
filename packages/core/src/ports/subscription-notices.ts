import type { SubscriptionNoticeKind } from '@na-regua/contracts'

/**
 * Os avisos da mensalidade ja enviados, e para quem — RF-111, RF-116, NR-262.
 *
 * Existe para o lojista receber cada aviso UMA vez: a varredura roda todo dia,
 * a janela do aviso dura varios, e um e-mail por dia sobre a mesma fatura
 * ensina a ignorar todos.
 */
export type SubscriptionNotices = {
  /** `reference` e a data que o aviso trata: a fatura do mes que vem avisa de novo. */
  jaAvisou(entry: {
    readonly companyId: string
    readonly kind: SubscriptionNoticeKind
    readonly reference: string
  }): Promise<boolean>

  /** So depois de o e-mail SAIR. Registrar antes esconderia a falha do envio. */
  registrar(entry: {
    readonly companyId: string
    readonly kind: SubscriptionNoticeKind
    readonly reference: string
    readonly sentAt: Date
  }): Promise<void>

  /** Quem responde pela loja: os donos ativos, com o nome dela. */
  destinatarios(companyId: string): Promise<{
    readonly loja: string
    readonly donos: readonly { readonly nome: string; readonly email: string }[]
  }>
}
