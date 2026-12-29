import type { InvoiceIssueResult, InvoiceRejection } from '@na-regua/contracts'
import type { CompanyId } from '../context.js'

/**
 * O pedido da NFC-e, gravado ANTES de ir para a fila — TRI-038, NR-426.
 *
 * O estorno precisa enxergar a nota que ainda nao saiu. Por isso o pedido nasce
 * com a venda travada, a mesma trava do estorno, e cada envio e carimbado antes de
 * falar com o provedor: sem carimbo, e certo que nada saiu.
 *
 * Tudo aqui e do ambiente em uso (NR-264), e quem confere hora e o banco: a api e
 * o worker podem estar em maquinas com relogios diferentes.
 */

/**
 * Quanto depois do ultimo envio o "nao conheco esta nota" do provedor vira prova.
 * Antes disso o pedido ainda pode estar chegando la: a nossa espera e de 20 s, e
 * o resto e folga.
 */
export const JANELA_DO_ENVIO_MS = 2 * 60_000

/** Quem fala com o provedor segura a vez por no maximo isto. O worker pode cair no meio. */
export const VEZ_DE_ENVIAR_MS = 60_000

/** Qual pedido. O instante distingue o de agora do que ficou velho na fila. */
export type InvoiceRequestKey = {
  readonly companyId: CompanyId
  readonly saleId: string
  readonly requestedAt: string
}

export type OpenedInvoiceRequest =
  | {
      /** `already-open`: havia um pedido andando, e e ele que vale. */
      readonly status: 'opened' | 'already-open'
      readonly requestedAt: string
      readonly requestedBy: string | null
    }
  /** O estorno chegou antes. */
  | { readonly status: 'sale-reversed' }
  /** A nota ja tem desfecho. */
  | { readonly status: 'settled' }

export type SendingTurn =
  | {
      readonly status: 'granted'
      /** Nulo = nunca enviada. Com data, pergunta-se ao provedor antes de enviar. */
      readonly lastSentAt: string | null
      /** O estorno parou os envios: so se consulta. */
      readonly isWithdrawn: boolean
    }
  /** Outro envio desta venda esta no meio. */
  | { readonly status: 'busy' }
  /** Este pedido nao vale mais: estornado, resolvido ou trocado por outro. */
  | { readonly status: 'denied' }

export type PendingInvoiceRequest = {
  readonly saleId: string
  readonly requestedAt: string
  readonly requestedBy: string | null
  readonly isSaleReversed: boolean
}

export type InvoiceRequestStore = {
  /**
   * Abre o pedido, travando a venda. Rejeitada volta a processar; retirada pelo
   * estorno que nao aconteceu volta a poder ser enviada.
   */
  open(
    companyId: CompanyId,
    saleId: string,
    request: { readonly requestedAt: Date; readonly requestedBy: string | null },
  ): Promise<OpenedInvoiceRequest>

  /**
   * Pede a vez de falar com o provedor. O job de antes desta guarda nao tem pedido
   * gravado: aqui ele ganha um, se a venda ainda estiver de pe, e conta como ja
   * enviado, porque nao ha como saber.
   */
  beginSending(
    key: InvoiceRequestKey & { readonly requestedBy: string | null },
  ): Promise<SendingTurn>

  /**
   * Carimba o envio, e so entao se envia. `undefined` quando o estorno chegou
   * antes: nao envie. Devolve o instante do carimbo.
   */
  markSent(key: InvoiceRequestKey): Promise<string | undefined>

  /** Devolve a vez. */
  endSending(key: InvoiceRequestKey): Promise<void>

  /** Para os envios. `undefined` quando nao ha mais pedido andando. */
  withdraw(
    companyId: CompanyId,
    saleId: string,
  ): Promise<{ readonly lastSentAt: string | null } | undefined>

  /**
   * Encerra o pedido que o provedor nao conhece. `false`, sem mudar nada, se um
   * envio ainda pode estar chegando la (`JANELA_DO_ENVIO_MS`).
   */
  closeNotSent(companyId: CompanyId, saleId: string, rejection: InvoiceRejection): Promise<boolean>

  /** Grava o desfecho. `isNew` e falso quando a nota ja tinha um, e e ele que volta. */
  save(invoice: {
    readonly companyId: string
    readonly saleId: string
    readonly resultado: InvoiceIssueResult
  }): Promise<{ readonly resultado: InvoiceIssueResult; readonly isNew: boolean }>

  /** Os pedidos parados desta loja, do mexido ha mais tempo para o mais recente. */
  listPending(companyId: CompanyId): Promise<readonly PendingInvoiceRequest[]>
}
