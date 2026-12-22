import type { SettledInvoice, Subscription, SubscriptionStatus } from '@na-regua/contracts'

/**
 * A assinatura no nosso banco — NR-063, RF-110 a RF-118.
 *
 * **Esta e a fonte da verdade sobre o acesso do lojista**, e nao o provedor.
 * O `SubscriptionProvider` sabe de recorrencia e cobranca; quem responde "esta
 * loja pode lancar hoje?" e esta tabela. Duas fontes de verdade para essa
 * pergunta divergiriam, e a divergencia apareceria como loja travada em dia ou
 * loja liberada sem pagar.
 *
 * Uma assinatura por empresa — a `UNIQUE (company_id)` do schema. Por isso
 * nada aqui recebe um `subscriptionId`: a empresa JA e a chave.
 */
export type SubscriptionRepository = {
  /** `undefined` quando a empresa ainda nao tem assinatura — estado normal. */
  findByCompany(companyId: string): Promise<Subscription | undefined>

  /**
   * Cria a assinatura em periodo de teste — RF-110.
   *
   * **Idempotente**: chamar de novo para a mesma empresa devolve a que ja
   * existe, sem criar uma segunda nem estender o prazo. O cadastro pode ser
   * repetido (uma retentativa de rede, um job que reprocessa), e cada
   * repeticao renovando o teste seria teste infinito de graca.
   */
  startTrial(entry: {
    readonly companyId: string
    readonly planCode: string
    /** Instante em que o teste acaba. */
    readonly trialEndsAt: Date
    readonly createdAt: Date
  }): Promise<Subscription>

  /**
   * Grava o estado que a maquina de estados decidiu.
   *
   * Recebe o estado JA decidido, e nao o evento: quem decide e `avancar`, em
   * `subscriptions/estado.ts`, que e puro e testado. Deixar o repositorio
   * decidir espalharia a regra por SQL, onde ela deixa de ser testavel em
   * milissegundos.
   *
   * `restrictedAt` e `cancelledAt` vao juntos e podem ser `null`: voltar de
   * `restricted` para `active` (RF-118) tem de LIMPAR a marca do bloqueio, e
   * nao so trocar o status — senao a tela continuaria dizendo desde quando a
   * loja esta bloqueada.
   */
  updateStatus(entry: {
    readonly companyId: string
    readonly status: SubscriptionStatus
    readonly restrictedAt: Date | null
    readonly cancelledAt: Date | null
    readonly updatedAt: Date
  }): Promise<void>

  /**
   * A recorrencia desta empresa no provedor — NR-063. `null` antes de assinar.
   *
   * Fora do `Subscription` de proposito: e identificador do provedor, nao
   * vocabulario do nosso negocio, e nao tem por que chegar a tela.
   */
  providerSubscriptionIdOf(companyId: string): Promise<string | null>

  /**
   * Grava o plano escolhido e a recorrencia criada no provedor — NR-063. Desfaz o
   * cancelamento pedido, se havia um: escolher um plano e voltar atras.
   */
  linkToProvider(entry: {
    readonly companyId: string
    readonly planCode: string
    readonly providerSubscriptionId: string
    readonly providerStatus: string
    readonly nextDueDate: string
    readonly couponId: string | null
    readonly updatedAt: Date
  }): Promise<void>

  /** Troca o plano, mantendo a recorrencia — NR-075. */
  changePlan(entry: {
    readonly companyId: string
    readonly planCode: string
    readonly updatedAt: Date
  }): Promise<void>

  /**
   * O vencimento em aberto — de onde a tolerancia conta (RF-116). Atualizado
   * pelo aviso do provedor: paga, vai para o mes seguinte; vencida, fica nela.
   */
  setNextDueDate(entry: {
    readonly companyId: string
    readonly nextDueDate: string
    readonly updatedAt: Date
  }): Promise<void>

  /**
   * Grava o pedido de cancelamento, ou o desfaz — NR-305.
   *
   * `cancelledAt` e quando a loja pediu; `endsAt` e o ultimo dia ja pago. Com os
   * dois, a loja continua no estado em que estava ate `endsAt`, e e a passagem do
   * tempo que a encerra.
   */
  setCancellation(entry: {
    readonly companyId: string
    readonly status: SubscriptionStatus
    readonly cancelledAt: Date | null
    readonly endsAt: Date | null
    readonly restrictedAt: Date | null
    readonly updatedAt: Date
  }): Promise<void>

  /** Solta a recorrencia cancelada: sem vinculo e sem vencimento em aberto. */
  unlinkFromProvider(entry: {
    readonly companyId: string
    readonly forgetCoupon: boolean
    readonly updatedAt: Date
  }): Promise<void>

  /**
   * Guarda as mensalidades pagas (e marca as estornadas) — NR-279.
   *
   * Uma linha por fatura do provedor: gravar a mesma lista de novo nao muda
   * nada. E desta gravacao que nasce a comissao de quem indicou a loja, no
   * proprio banco. Devolve quantas mensalidades eram novas ou mudaram.
   */
  recordSettledInvoices(entry: {
    readonly companyId: string
    readonly invoices: readonly SettledInvoice[]
  }): Promise<number>
}
