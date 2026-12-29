import type { CompanyMetricFacts, SaleFacts } from '../ports/platform-metrics.js'

/**
 * As vendas que contam como uso da loja — FR-024, casos de borda da spec 014.
 *
 * - Cancelada ou devolvida inteira nao conta, como em todo relatorio do
 *   sistema. A devolucao parcial nao muda a situacao da venda, e ela conta.
 * - Registrada em sessao de Super Admin nao e a loja usando.
 * - Anterior a criacao da conta e historico importado: nao diz nada sobre
 *   adocao, e daria um "tempo ate a primeira venda" negativo.
 */
export function salesThatCount(company: CompanyMetricFacts): readonly SaleFacts[] {
  return company.sales.filter(
    (s) =>
      s.status !== 'cancelled' &&
      s.status !== 'returned' &&
      !s.isByPlatformAdmin &&
      !s.isBeforeAccount,
  )
}

export const countSales = (sales: readonly SaleFacts[]): number =>
  sales.reduce((total, s) => total + s.count, 0)

/** O instante mais antigo, ou `null` sem nenhum. */
export const earliest = (dates: readonly Date[]): Date | null =>
  dates.reduce<Date | null>((min, d) => (min === null || d < min ? d : min), null)

/** Encerrada: desativada, apagada, ou com a assinatura cancelada. */
export const isClosedCompany = (c: CompanyMetricFacts): boolean =>
  !c.isActive || c.deletedAt !== null || c.subscription?.status === 'cancelled'
