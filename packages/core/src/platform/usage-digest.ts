import type { AiUsage } from '@na-regua/contracts'
import type { CompanyId } from '../context.js'
import { diaNoFuso } from '../dia-no-fuso.js'
import type { CompanyMetricFacts, CompanyMetrics } from '../ports/platform-metrics.js'
import { summarizeAiUsage } from './ai-usage.js'
import { byLongestStalled, companyFunnel } from './company-funnel.js'

export type UsageDigestDeps = {
  readonly companyMetrics: CompanyMetrics
  readonly listCompanyIds: () => Promise<readonly CompanyId[]>
  readonly timeZone: string
}

export type UsageDigestInput = {
  /** Dias de calendario, os dois inclusive: de segunda a domingo, no resumo. */
  readonly from: string
  readonly to: string
  /** A partir de quantos dias sem avancar a loja entra na lista. */
  readonly minDaysStalled: number
}

/** So ids: o resumo vai para o Discord, onde nome de loja nao entra (FR-013). */
export type UsageDigest = {
  /** A conta inteira do intervalo, inclusive sessao de Super Admin: e o que a fatura cobra. */
  readonly aiUsage: AiUsage
  readonly aiUsageByCompany: readonly { readonly companyId: CompanyId; readonly usage: AiUsage }[]
  /** Mais paradas primeiro. Sem as encerradas e as que concluiram o funil. */
  readonly stalledCompanies: readonly {
    readonly companyId: CompanyId
    readonly step: NonNullable<ReturnType<typeof companyFunnel>['currentStep']>
    readonly daysStalled: number
  }[]
}

/**
 * O custo de IA de um intervalo e as lojas paradas no funil — para a rotina do
 * sistema que monta o resumo semanal (FR-012, NR-406).
 *
 * Sem Super Admin e sem atravessar a RLS: percorre as lojas uma a uma, cada uma
 * no proprio contexto. As lojas de teste entram no custo, que e pago do mesmo
 * jeito, e ficam fora da lista de paradas.
 */
export async function readUsageDigest(
  deps: UsageDigestDeps,
  input: UsageDigestInput,
  now: Date,
): Promise<UsageDigest> {
  const { timeZone } = deps
  const companies: CompanyMetricFacts[] = []
  for (const companyId of await deps.listCompanyIds()) {
    const facts = await deps.companyMetrics.factsOf(companyId, {
      from: input.from,
      to: input.to,
      timeZone,
    })
    if (facts !== undefined) companies.push(facts)
  }

  const today = diaNoFuso(now, timeZone)
  return {
    aiUsage: summarizeAiUsage(companies.flatMap((c) => c.aiTurns)),
    aiUsageByCompany: companies
      .filter((c) => c.aiTurns.length > 0)
      .map((c) => ({ companyId: c.companyId, usage: summarizeAiUsage(c.aiTurns) })),
    stalledCompanies: companies
      .filter((c) => !c.isTest)
      .map((c) => companyFunnel(c, today, timeZone))
      .toSorted(byLongestStalled)
      .flatMap(({ companyId, currentStep, daysStalled }) =>
        currentStep === null || daysStalled === null || daysStalled < input.minDaysStalled
          ? []
          : [{ companyId, step: currentStep, daysStalled }],
      ),
  }
}
