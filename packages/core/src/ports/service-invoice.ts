import type {
  AmbienteFiscal,
  CancelServiceInvoiceRequest,
  InvoiceRejection,
  ServiceInvoiceCancellation,
  ServiceInvoiceRequest,
  ServiceInvoiceResult,
} from '@na-regua/contracts'
import type { CompanyId } from '../context.js'

/**
 * Portas da NFS-e da venda — DEC-031, NR-241.
 *
 * A NFS-e nacional e assincrona: o pedido vira "processando" e a autorizacao
 * chega depois, por consulta. Por isso ha uma fila com DOIS trabalhos — emitir
 * e consultar de novo — e uma guarda que lembra em que pe cada venda esta.
 */

/** Um item da venda, com o NBS do produto: e o NBS que faz dele um servico. */
export type ItemDaVendaParaNfse = {
  readonly description: string
  readonly quantity: number
  /** Quanto desta linha o cliente ja devolveu: nao vai na nota — TRI-094. */
  readonly returnedQuantity: number
  readonly unitPriceCents: number
  readonly nbsCode: string | null
}

export type VendaParaNfse = {
  readonly saleId: string
  /** Quando a venda aconteceu — o dia de competencia do ISS. */
  readonly soldAt: Date
  /** Desconto no total da venda, dividido entre mercadoria e servico. */
  readonly discountCents: number
  /** Preco cheio do que ja voltou, ANTES do desconto da venda — TRI-094. */
  readonly returnedAmountCents: number
  readonly items: readonly ItemDaVendaParaNfse[]
  readonly customer:
    { readonly document?: string; readonly name?: string; readonly email?: string } | undefined
}

export type EmpresaParaNfse = {
  readonly cnpj: string
  readonly municipalRegistration: string | null
  readonly city: string | null
  readonly state: string | null
  readonly cityIbgeCode: string | null
  readonly taxRegime: string
  readonly nationalServiceCode: string | null
  readonly issRatePercent: number | null
}

/** O que a NFS-e diz do servico, e o que a tela mostra dela. */
export type ServiceInvoiceContent = {
  readonly amountCents: number
  readonly discountCents: number
  readonly description: string
}

export type EstadoDaNfse = 'processing' | 'authorized' | 'rejected' | 'cancelled'

/** A NFS-e como a guarda lembra dela. */
export type NfseGuardada = {
  /** Onde a nota saiu — NR-264. */
  readonly environment: AmbienteFiscal
  readonly status: EstadoDaNfse
  readonly amountCents: number
  readonly discountCents: number
  readonly description: string
  readonly number: string | null
  readonly accessKey: string | null
  readonly verificationCode: string | null
  readonly danfseUrl: string | null
  readonly publicUrl: string | null
  readonly rejection: InvoiceRejection | null
  readonly requestedAt: string
  /** O estorno parou os envios: so se consulta — TRI-038. */
  readonly isWithdrawn: boolean
  readonly issuedAt: string | null
  readonly cancelledAt: string | null
  readonly lastCheckedAt: string | null
  readonly checks: number
}

export type ServiceInvoiceRepository = {
  saleForNfse(companyId: CompanyId, saleId: string): Promise<VendaParaNfse | undefined>
  companyForNfse(companyId: CompanyId): Promise<EmpresaParaNfse | undefined>
  /** Guarda o codigo IBGE achado pela cidade, para nao procurar de novo. */
  saveCityCode(companyId: CompanyId, cityIbgeCode: string): Promise<void>
  find(companyId: CompanyId, saleId: string): Promise<NfseGuardada | undefined>
  /**
   * Abre o pedido como "processando", com a venda TRAVADA: cria a linha, ou devolve
   * a rejeitada a esse estado. `already-open` quando ja ha uma que nao foi rejeitada
   * — dois cliques ao mesmo tempo, e so um pode mandar a nota. `sale-reversed`
   * quando o estorno chegou antes (TRI-038).
   */
  open(
    companyId: CompanyId,
    saleId: string,
    pedido: ServiceInvoiceContent & { readonly requestedAt: Date },
  ): Promise<'opened' | 'already-open' | 'sale-reversed'>
  /**
   * Carimba o envio ANTES de falar com o provedor — TRI-038. `false` quando este
   * pedido nao vale mais: outro no lugar, ja resolvido, ou retirado pelo estorno.
   * Grava junto o que esta sendo enviado: a venda pode ter sido devolvida em parte
   * desde o pedido (TRI-094).
   */
  markSent(
    companyId: CompanyId,
    saleId: string,
    requestedAt: string,
    content: ServiceInvoiceContent,
  ): Promise<boolean>
  /** Para os envios. `undefined` quando nao ha pedido andando. */
  withdraw(
    companyId: CompanyId,
    saleId: string,
  ): Promise<{ readonly lastSentAt: string | null } | undefined>
  /**
   * Encerra o pedido que o provedor nao conhece. `false`, sem mudar nada, se um
   * envio ainda pode estar chegando la (`JANELA_DO_ENVIO_MS`).
   */
  closeNotSent(companyId: CompanyId, saleId: string, rejection: InvoiceRejection): Promise<boolean>
  /**
   * Grava o que o provedor disse, e conta a consulta. `false` quando a nota ja nao
   * estava processando: a fila, o aviso da Focus e a tela perguntam pela mesma, e
   * so um deles a tira desse estado.
   */
  record(
    companyId: CompanyId,
    saleId: string,
    resultado: ServiceInvoiceResult,
    em: Date,
  ): Promise<boolean>
  markCancelled(
    companyId: CompanyId,
    saleId: string,
    reason: string,
    em: Date,
    /** Onde o provedor guarda o XML do cancelamento — NR-267. */
    xmlPath?: string,
  ): Promise<void>
}

/** O emissor — implementado em `fiscal` (`criarEmissorNfsenFocus` e o falso). */
export type ServiceInvoiceIssuer = {
  issue(request: ServiceInvoiceRequest): Promise<ServiceInvoiceResult>
  consult(request: {
    readonly companyId: string
    readonly saleId: string
  }): Promise<ServiceInvoiceResult | undefined>
  cancel(request: CancelServiceInvoiceRequest): Promise<ServiceInvoiceCancellation>
}

export type ServiceInvoiceCheck = {
  readonly companyId: string
  readonly saleId: string
  /** Quantas consultas ja foram feitas por este pedido. */
  readonly checks: number
  /** Avulsa (aviso da Focus — NR-245): consulta uma vez e nao agenda a proxima. */
  readonly oneOff?: true | undefined
  /** Quem pediu a nota. Ausente no aviso da Focus, que nao sabe. */
  readonly requestedBy?: string | undefined
}

export type ServiceInvoiceQueue = {
  enqueueIssue(request: ServiceInvoiceRequest): Promise<void>
  enqueueCheck(check: ServiceInvoiceCheck, delayMs: number): Promise<void>
}

/** Codigo IBGE do municipio pelo nome e UF — a NFS-e pede, o cadastro nao tem. */
export type CityCodeLookup = {
  codigoIbge(uf: string, cidade: string): Promise<string | undefined>
}
