import type { CompanyId } from '../context.js'

export type ProdutoAbaixoDoMinimo = {
  readonly id: string
  readonly description: string
  readonly unitOfMeasure: string
  readonly stock: number
  readonly minStock: number
}

/** O que o resumo diario de estoque baixo le e lembra — RF-026. */
export type LowStockNotices = {
  /**
   * Os produtos que cairam abaixo do minimo e ainda nao entraram num resumo.
   *
   * Tambem REARMA quem foi reposto: sem isso, o produto que faltou uma vez
   * nunca mais seria avisado.
   */
  newlyBelowMinimum(companyId: CompanyId): Promise<readonly ProdutoAbaixoDoMinimo[]>

  /** So depois de o e-mail SAIR. Marcar antes esconderia a falha do envio. */
  markNotified(companyId: CompanyId, productIds: readonly string[], at: Date): Promise<void>
}
