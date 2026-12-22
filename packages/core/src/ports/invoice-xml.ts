import type { CompanyId } from '../context.js'

/**
 * O XML da nota guardado conosco — RNF-037, NR-267.
 *
 * O provedor devolve o endereco do arquivo; a guarda legal de cinco anos e
 * nossa. Estas portas separam o que falta baixar (o banco) de como se baixa (o
 * provedor).
 */

export type TipoDeNota = 'nfce' | 'nfse'

/** A autorizacao e o cancelamento sao dois documentos, cada um com o seu XML. */
export type EventoDaNota = 'authorization' | 'cancellation'

export type XmlPendente = {
  readonly kind: TipoDeNota
  readonly event: EventoDaNota
  readonly invoiceId: string
  /** O endereco no provedor, relativo (`/arquivos/...`). */
  readonly path: string
  /** Para conferir que o arquivo e DESTA nota. Nula em NFS-e sem chave. */
  readonly accessKey: string | null
}

export type XmlDaVenda = {
  readonly accessKey: string | null
  /** `null` = ainda nao baixado. */
  readonly xml: string | null
  readonly pending: XmlPendente | null
}

export type InvoiceXmlArchive = {
  /** O que falta baixar, do mais antigo para o mais novo. */
  listPending(companyId: CompanyId, limit: number): Promise<readonly XmlPendente[]>
  store(companyId: CompanyId, item: XmlPendente, xml: string): Promise<void>
  /** O XML de autorizacao da nota da venda, ou `undefined` se nao ha nota. */
  findBySale(
    companyId: CompanyId,
    saleId: string,
    kind: TipoDeNota,
  ): Promise<XmlDaVenda | undefined>
}

export type InvoiceXmlDownloader = {
  /**
   * O conteudo do arquivo. `undefined` quando o provedor ainda nao o tem: a nota
   * acabou de sair e ele esta sendo montado. Falha de rede LANCA.
   */
  download(companyId: CompanyId, path: string): Promise<string | undefined>
}
