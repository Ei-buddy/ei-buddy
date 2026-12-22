import type {
  MyPartnerApplicationOutput,
  MyPartnerCommission,
  PartnerCommission,
  PendingPartnerApplication,
  PixKeyType,
} from '@na-regua/contracts'
import type { CompanyId, UserId } from '../context.js'

/**
 * Porta da candidatura de Parceiro — NR-115, ADR-0013.
 *
 * `partners`/`coupon_redemptions` sao cross-tenant no banco (mesmo desenho de
 * `company_connections`), entao esta porta nao e um repositorio CRUD comum —
 * cada metodo mapeia direto para uma funcao `SECURITY DEFINER` da migration
 * 0014. `core` nao sabe disso; so ve os metodos.
 */
export type PartnerApplicationRepository = {
  /**
   * Cria a candidatura (pending) e o cupom dela, inativo — chamado de dentro
   * do cadastro (`signup`). Lanca se PIX/mensagem faltarem ou o codigo do
   * cupom ja existir.
   */
  submit(input: {
    ownerUserId: UserId
    ownerCompanyId: CompanyId
    pixKey: string
    pixKeyType: PixKeyType
    message: string
    /**
     * Ausente = sugerido a partir do nome da empresa (RF-03 do prompt de
     * conta de parceiro). O adapter resolve a sugestao antes de submeter —
     * `core` nao sabe do algoritmo de sugestao, so que pode nao vir codigo.
     */
    couponCode: string | undefined
  }): Promise<{ partnerId: string; couponCode: string }>

  /** Reabre uma candidatura RECUSADA para pending. Lanca em qualquer outro estado. */
  /**
   * O nome de cupom ja esta em uso? Sem empresa no contexto: o cadastro
   * pergunta ANTES de criar a conta, para que um nome repetido nao deixe para
   * tras uma conta criada sem candidatura.
   */
  couponCodeTaken(code: string): Promise<boolean>

  resend(input: {
    ownerCompanyId: CompanyId
    pixKey: string
    pixKeyType: PixKeyType
    message: string
  }): Promise<void>

  /** A candidatura desta empresa, se houver. */
  mine(ownerCompanyId: CompanyId): Promise<MyPartnerApplicationOutput | undefined>

  /**
   * Fila de aprovacao.
   *
   * `requestedBy` viaja ate a funcao SQL, que confere `platform_admin_is` de
   * novo (defesa em profundidade, mesmo padrao de `company_connections_*`) —
   * mas quem barra ANTES, com `AppError.forbidden` legivel, e o caso de uso em
   * `core` (ver `review-partner-application.ts`). Chegar ate aqui sem ser
   * Super Admin ja seria um bug de outra camada.
   */
  listPending(requestedBy: UserId): Promise<readonly PendingPartnerApplication[]>

  /** Aprova ou recusa. Aprovar ativa o cupom junto (mesma transacao no banco). */
  review(input: {
    reviewedBy: UserId
    partnerId: string
    decision: 'approve' | 'reject'
    note: string | undefined
  }): Promise<void>

  /** Os Parceiros ativos com o que ganharam e receberam — NR-279. So Super Admin. */
  listCommissions(requestedBy: UserId): Promise<readonly PartnerCommission[]>

  /** O total do Parceiro que e esta empresa. `undefined` para quem nao e. */
  commissionOf(companyId: CompanyId): Promise<MyPartnerCommission | undefined>

  /**
   * Registra um Pix ja feito. Idempotente pelo `payoutId`; acima do saldo, ou
   * de um Parceiro que nao existe, LANCA `AppError` com a frase para a tela.
   */
  recordPayout(input: {
    requestedBy: UserId
    partnerId: string
    payoutId: string
    amountCents: number
    note: string | undefined
  }): Promise<void>
}

/**
 * Aviso de nova candidatura de Parceiro — NR-114.
 *
 * Porta, e nao o envio de e-mail direto, porque o destino e o canal sao da
 * composicao (hoje um endereco de configuracao; amanha, quem sabe, o sino do
 * painel). O caso de uso so diz QUE chegou uma candidatura.
 */
export type PartnerApplicationAlert = {
  candidaturaRecebida(info: {
    readonly companyName: string
    readonly email: string
    readonly couponCode: string | null
    readonly message: string
  }): Promise<void>
}

/**
 * Os avisos por e-mail a quem se CANDIDATA a Parceiro — achado do QA ("o
 * envio de e-mails para cadastro de parceiros nao funciona").
 *
 * Antes so quem aprova recebia aviso (`PartnerApplicationAlert`); quem se
 * candidatava nao recebia nada, nem na chegada, nem na decisao. Cada aviso e
 * independente e nunca derruba o fluxo: um e-mail que nao saiu nao pode
 * custar o cadastro nem a aprovacao.
 */
export type PartnerApplicantNotice = {
  recebida(info: {
    readonly companyName: string
    readonly email: string
    readonly couponCode: string | null
  }): Promise<void>
  aprovada(info: {
    readonly companyName: string
    readonly email: string
    readonly couponCode: string | null
  }): Promise<void>
  recusada(info: {
    readonly companyName: string
    readonly email: string
    readonly note: string | null
  }): Promise<void>
}
