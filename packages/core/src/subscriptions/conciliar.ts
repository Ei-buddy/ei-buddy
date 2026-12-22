import type { Subscription } from '@na-regua/contracts'
import type { SubscriptionProvider } from '../ports/subscription-provider.js'
import type { SubscriptionRepository } from '../ports/subscription-repository.js'
import { avancar, paraDecidir, type PoliticaDeAssinatura } from './estado.js'
import { hojeDaLoja } from '../dia-no-fuso.js'
import { umMesDepois } from './vencimento.js'

export type ConciliarDeps = {
  readonly subscriptions: SubscriptionRepository
  readonly provider: Pick<SubscriptionProvider, 'openInvoice'>
  readonly politica: PoliticaDeAssinatura
}

/**
 * Pergunta ao provedor o que a loja deve, ANTES de o relogio decidir — NR-262.
 *
 * O aviso do provedor e o caminho rapido, e nao o unico: depois de algumas
 * falhas o Asaas pausa a fila e para de avisar. Sem esta conferencia, a loja
 * que pagou por boleto num dia desses seria bloqueada pela varredura com o
 * dinheiro ja na nossa conta.
 *
 * A fatura em aberto mais antiga responde tudo:
 *
 * | No provedor                       | Para a loja                              |
 * | --------------------------------- | ---------------------------------------- |
 * | vencida                           | deve desde aquela data                   |
 * | a vencer, DEPOIS do que temos     | a que esperavamos foi paga               |
 * | nenhuma, e a nossa ja venceu      | quitada (ou perdoada no painel)          |
 * | nenhuma, antes do vencimento      | a do proximo mes ainda nao foi gerada    |
 *
 * Provedor fora do ar LANCA, e a loja fica como esta: na duvida sobre quem
 * pagou, ninguem e bloqueado.
 */
export async function conciliarComProvedor(
  deps: ConciliarDeps,
  assinatura: Subscription,
  agora: Date,
): Promise<Subscription> {
  if (assinatura.status === 'cancelled' || assinatura.nextDueDate === null) return assinatura
  const { companyId, nextDueDate: esperado } = assinatura
  const vinculo = await deps.subscriptions.providerSubscriptionIdOf(companyId)
  if (vinculo === null) return assinatura

  const aberta = await deps.provider.openInvoice(vinculo)
  const devendo = assinatura.status === 'overdue' || assinatura.status === 'restricted'
  const venceu = hojeDaLoja(agora) > esperado

  let vencimento: string
  let pago: boolean
  if (aberta === null) {
    if (!devendo && !venceu) return assinatura
    vencimento = umMesDepois(esperado)
    pago = true
  } else {
    vencimento = aberta.dueDate
    pago = aberta.status !== 'overdue' && aberta.dueDate > esperado
  }

  const transicao = pago
    ? avancar(paraDecidir(assinatura), { tipo: 'pago' }, deps.politica)
    : aberta?.status === 'overdue'
      ? avancar(paraDecidir(assinatura), { tipo: 'pagamento_recusado' }, deps.politica)
      : { status: assinatura.status, mudou: false }

  if (transicao.mudou) {
    await deps.subscriptions.updateStatus({
      companyId,
      status: transicao.status,
      restrictedAt: null,
      cancelledAt: null,
      updatedAt: agora,
    })
  }
  if (vencimento !== esperado) {
    await deps.subscriptions.setNextDueDate({
      companyId,
      nextDueDate: vencimento,
      updatedAt: agora,
    })
  }
  if (!transicao.mudou && vencimento === esperado) return assinatura
  return {
    ...assinatura,
    status: transicao.status,
    nextDueDate: vencimento,
    restrictedAt: transicao.mudou ? null : assinatura.restrictedAt,
  }
}
