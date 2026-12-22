import type { Subscription } from '@na-regua/contracts'
import { AppError } from '../app-error.js'
import type { ExecutionContext } from '../context.js'
import { hojeDaLoja } from '../dia-no-fuso.js'
import type { SubscriptionProvider } from '../ports/subscription-provider.js'
import type { SubscriptionRepository } from '../ports/subscription-repository.js'

/**
 * Cancelar a mensalidade — RF-152, NR-305.
 *
 * A pagina publica promete "cancele quando quiser, sem fidelidade", e nao havia
 * botao: so o suporte, pelo painel do provedor. O que acontece depende do que ja
 * foi pago:
 *
 * | Situacao             | Depois de cancelar                                    |
 * | -------------------- | ----------------------------------------------------- |
 * | em dia               | funciona ate o fim do periodo pago, e entao encerra   |
 * | em teste, com plano  | funciona ate o fim do teste, e entao encerra          |
 * | atrasada ou restrita | encerra na hora: nao ha periodo pago para usar        |
 *
 * Encerrar cedo quem esta em dia seria ficar com o dinheiro do mes. Ler e
 * exportar continuam valendo depois de encerrada (RF-117, RF-126), e escolher um
 * plano de novo — antes ou depois do fim — reabre a loja (`assinar`).
 */

export type CancelarDeps = {
  readonly subscriptions: SubscriptionRepository
  readonly provider: Pick<SubscriptionProvider, 'cancelSubscription' | 'settledInvoices'>
}

export async function cancelarAssinatura(
  deps: CancelarDeps,
  ctx: ExecutionContext,
): Promise<Subscription> {
  if (ctx.role !== 'owner') {
    throw AppError.forbidden('Só o dono da loja cancela a assinatura.')
  }

  const atual = await deps.subscriptions.findByCompany(ctx.companyId)
  if (atual === undefined) throw semPlano()

  /* Ja cancelada: repetir o clique nao e erro. Se a primeira vez parou no meio,
     esta termina o servico no provedor. */
  if (atual.cancelledAt !== null) {
    await concluirCancelamento(deps, ctx)
    return (await deps.subscriptions.findByCompany(ctx.companyId)) ?? atual
  }

  if ((await deps.subscriptions.providerSubscriptionIdOf(ctx.companyId)) === null) throw semPlano()

  const usaAte = ultimoDiaDeUso(atual, hojeDaLoja(ctx.now))

  /*
   * O pedido e gravado ANTES de falar com o provedor: ele avisa "assinatura
   * removida" segundos depois, e um aviso que chegasse sem o pedido gravado
   * encerraria na hora a loja que pagou o mes.
   */
  await deps.subscriptions.setCancellation({
    companyId: ctx.companyId,
    status: usaAte === null ? 'cancelled' : atual.status,
    cancelledAt: ctx.now,
    endsAt: usaAte === null ? null : new Date(`${usaAte}T23:59:59.999Z`),
    restrictedAt: null,
    updatedAt: ctx.now,
  })

  try {
    await concluirCancelamento(deps, ctx)
  } catch (erro) {
    /* O provedor nao cancelou: a cobranca continua, e a tela tem de dizer isso.
       A loja volta ao que era, em vez de parecer cancelada e ser cobrada. */
    await deps.subscriptions.setCancellation({
      companyId: ctx.companyId,
      status: atual.status,
      cancelledAt: null,
      endsAt: null,
      restrictedAt: atual.restrictedAt === null ? null : new Date(atual.restrictedAt),
      updatedAt: ctx.now,
    })
    throw erro
  }

  return (await deps.subscriptions.findByCompany(ctx.companyId)) ?? atual
}

/**
 * Para a recorrencia no provedor e solta o vinculo. Nada a fazer sem vinculo.
 *
 * Separada porque a varredura diaria tambem a chama: se o processo cair entre o
 * pedido gravado e o provedor, a loja ficaria cancelada na tela e cobrada no mes
 * seguinte. Cancelar duas vezes la nao e erro.
 */
export async function concluirCancelamento(
  deps: CancelarDeps,
  ctx: ExecutionContext,
): Promise<void> {
  const vinculo = await deps.subscriptions.providerSubscriptionIdOf(ctx.companyId)
  if (vinculo === null) return

  /* As pagas saem do provedor antes de soltar o vinculo, que e por onde elas se
     acham: delas nasce a comissao de quem indicou (NR-279). */
  const pagas = await deps.provider.settledInvoices(vinculo)
  if (pagas.length > 0) {
    await deps.subscriptions.recordSettledInvoices({ companyId: ctx.companyId, invoices: pagas })
  }

  await deps.provider.cancelSubscription({
    companyId: ctx.companyId,
    providerSubscriptionId: vinculo,
    reason: 'Cancelada pelo lojista no sistema.',
    requestedAt: ctx.now.toISOString(),
  })

  await deps.subscriptions.unlinkFromProvider({
    companyId: ctx.companyId,
    /* O desconto e da primeira mensalidade PAGA: quem cancelou antes de pagar
       ainda nao usou o cupom. */
    forgetCoupon: !pagas.some((p) => !p.refunded),
    updatedAt: ctx.now,
  })
}

/** O ultimo dia ja pago, ou de teste. Nulo: nao ha o que usar, encerra na hora. */
function ultimoDiaDeUso(assinatura: Subscription, hoje: string): string | null {
  const fim =
    assinatura.status === 'trial'
      ? (assinatura.trialEndsAt?.slice(0, 10) ?? hoje)
      : assinatura.status === 'active'
        ? (assinatura.nextDueDate ?? hoje)
        : null
  if (fim === null) return null
  return fim > hoje ? fim : hoje
}

const semPlano = () =>
  AppError.conflict('Esta loja ainda não escolheu um plano, então não há cobrança para cancelar.')
