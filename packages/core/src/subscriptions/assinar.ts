import {
  planoPorCodigo,
  type CouponApplication,
  type SubscribeInput,
  type Subscription,
  type SubscriptionInvoice,
  type SubscriptionInvoiceStatus,
} from '@na-regua/contracts'
import { AppError } from '../app-error.js'
import type { ExecutionContext } from '../context.js'
import type { CouponRepository } from '../ports/coupon-repository.js'
import type { CompanyRepository } from '../ports/registration-repositories.js'
import type { SubscriptionProvider } from '../ports/subscription-provider.js'
import type { SubscriptionRepository } from '../ports/subscription-repository.js'
import { avancar, paraDecidir, type PoliticaDeAssinatura } from './estado.js'
import { hojeDaLoja } from '../dia-no-fuso.js'
import { concluirCancelamento } from './cancelar.js'
import { previewCouponForCompany } from './preview-coupon.js'
import { vencimentoDepoisDePagar } from './vencimento.js'

/**
 * Assinar um plano e pagar a mensalidade — RF-112, RF-114, NR-063.
 *
 * O provedor (Asaas, conta-pai) guarda a recorrencia e gera as faturas; a
 * NOSSA tabela continua sendo a unica que decide o acesso. Nada aqui ativa a
 * loja por ter criado a assinatura: quem ativa e o pagamento confirmado — o
 * aviso do provedor ou, enquanto o QR esta aberto, a confirmacao que a propria
 * tela pede (`situacaoDaFatura`).
 */

export type AssinarDeps = {
  readonly subscriptions: SubscriptionRepository
  readonly provider: Pick<
    SubscriptionProvider,
    | 'ensureCustomer'
    | 'createSubscription'
    | 'discountFirstInvoice'
    | 'changePlan'
    | 'cancelSubscription'
    | 'settledInvoices'
  >
  readonly companies: Pick<CompanyRepository, 'findById'>
  readonly coupons: CouponRepository
  readonly politica: PoliticaDeAssinatura
}

/** So quem responde pela loja escolhe quanto ela paga. */
function exigirDono(ctx: ExecutionContext): void {
  if (ctx.role !== 'owner') {
    throw AppError.forbidden('Só o dono da loja escolhe o plano.')
  }
}

/**
 * Escolhe o plano: cria a recorrencia no provedor, ou troca o plano da que ja
 * existe.
 *
 * **Quando vence a primeira fatura.** Em teste, no ultimo dia do teste: quem
 * assina no 3o dia nao paga pelos dias de graca que ainda tem. Fora do teste
 * (restrita, vencida, ou loja de antes da cobranca existir), hoje — e o que
 * libera o acesso e o pagamento dela.
 *
 * **O cupom vale um ciclo (ADR-0013).** A recorrencia nasce pelo preco cheio e
 * so a primeira fatura recebe o desconto. Mandar o valor com desconto na
 * recorrencia faria o desconto valer para sempre.
 */
export async function assinar(
  deps: AssinarDeps,
  ctx: ExecutionContext,
  entrada: SubscribeInput,
): Promise<Subscription> {
  exigirDono(ctx)
  const plano = planoPorCodigo(entrada.planCode)
  if (plano === undefined) throw AppError.validation('Plano inválido.')

  /* Cancelou e voltou (NR-305): a recorrencia antiga acaba antes de nascer outra.
     Quase sempre ja acabou; so sobra algo se o cancelamento parou no meio. */
  const antes = await deps.subscriptions.findByCompany(ctx.companyId)
  if (antes !== undefined && antes.cancelledAt !== null) await concluirCancelamento(deps, ctx)
  const atual = await deps.subscriptions.findByCompany(ctx.companyId)

  /* Ja tem recorrencia: escolher outro plano e TROCAR, nao assinar de novo.
     Duas recorrencias seriam a loja paga em dobro todo mes. */
  const vinculo = await deps.subscriptions.providerSubscriptionIdOf(ctx.companyId)
  if (vinculo !== null && atual !== undefined) {
    if (atual.planCode === plano.code) return atual
    await deps.provider.changePlan(vinculo, {
      planCode: plano.code,
      amountCents: plano.monthlyPriceCents,
    })
    await deps.subscriptions.changePlan({
      companyId: ctx.companyId,
      planCode: plano.code,
      updatedAt: ctx.now,
    })
    return (await deps.subscriptions.findByCompany(ctx.companyId)) ?? atual
  }

  const empresa = await deps.companies.findById(ctx.companyId)
  if (empresa === undefined) throw AppError.notFound('Empresa não encontrada.')

  /* O cupom e conferido e RESGATADO antes de falar com o provedor: recusa e
     resposta normal (RF-115), e nao pode deixar uma recorrencia criada pela
     metade. Ate a NR-278 o resgate vinha depois, e a recusa dele (a loja ja
     tinha usado o cupom no cadastro) deixava a mensalidade criada no Asaas sem
     vinculo com a loja. Se o provedor falhar daqui para a frente, o resgate
     fica gravado e a proxima tentativa o encontra. */
  const cupom = await cupomDaPrimeiraMensalidade(
    deps,
    ctx,
    plano.monthlyPriceCents,
    entrada,
    atual?.couponId ?? null,
  )

  const hoje = hojeDaLoja(ctx.now)
  /* O que a loja ja tem direito de usar: o teste, ou o mes pago de quem cancelou e
     mudou de ideia antes do fim. */
  const jaCoberto =
    atual?.status === 'trial'
      ? (atual.trialEndsAt?.slice(0, 10) ?? null)
      : atual?.status === 'active'
        ? (atual.currentPeriodEndsAt?.slice(0, 10) ?? null)
        : null
  const primeiroVencimento = jaCoberto !== null && jaCoberto >= hoje ? jaCoberto : hoje

  /* Loja sem assinatura nenhuma (criada antes de a cobranca ser ligada):
     ganha a linha agora, como teste que acaba no dia do vencimento — dali a
     regra do estado leva para a tolerancia se a fatura nao for paga. */
  if (atual === undefined) {
    await deps.subscriptions.startTrial({
      companyId: ctx.companyId,
      planCode: plano.code,
      trialEndsAt: new Date(`${primeiroVencimento}T23:59:59.999Z`),
      createdAt: ctx.now,
    })
  }

  const cliente = await deps.provider.ensureCustomer({
    companyId: ctx.companyId,
    name: empresa.tradeName.trim() || empresa.legalName,
    cpfCnpj: empresa.cnpj.replace(/\D/g, ''),
    email: empresa.email.trim() === '' ? null : empresa.email,
    mobilePhone: empresa.phone.replace(/\D/g, '') || null,
  })

  const recorrencia = await deps.provider.createSubscription({
    companyId: ctx.companyId,
    customerReference: cliente,
    planCode: plano.code,
    amountCents: plano.monthlyPriceCents,
    firstDueDate: primeiroVencimento,
    /* O `company_id`: e por ele que o aviso do provedor diz de qual loja fala. */
    externalReference: ctx.companyId,
    requestedAt: ctx.now.toISOString(),
  })

  if (cupom !== null && cupom.finalCents < plano.monthlyPriceCents) {
    await deps.provider.discountFirstInvoice(recorrencia.providerSubscriptionId, cupom.finalCents)
  }

  await deps.subscriptions.linkToProvider({
    companyId: ctx.companyId,
    planCode: plano.code,
    providerSubscriptionId: recorrencia.providerSubscriptionId,
    providerStatus: recorrencia.providerStatus,
    nextDueDate: recorrencia.nextDueDate,
    /* O cupom ja usado continua anotado: e o que impede o desconto de voltar a
       cada vez que a loja cancela e assina de novo. */
    couponId: cupom?.couponId ?? atual?.couponId ?? null,
    updatedAt: ctx.now,
  })

  /* Encerrada que volta deve a primeira fatura, como a restrita: o acesso volta
     com o pagamento, e nao com o clique. */
  if (atual?.status === 'cancelled') {
    await deps.subscriptions.updateStatus({
      companyId: ctx.companyId,
      status: 'restricted',
      restrictedAt: ctx.now,
      cancelledAt: null,
      updatedAt: ctx.now,
    })
  }

  const gravada = await deps.subscriptions.findByCompany(ctx.companyId)
  if (gravada === undefined) throw new Error('A assinatura não ficou gravada.')
  return gravada
}

/**
 * O cupom que vale nesta assinatura: o do cadastro, mesmo que ninguem o digite
 * de novo — a tela do cadastro prometeu o desconto —, ou o digitado agora.
 */
async function cupomDaPrimeiraMensalidade(
  deps: Pick<AssinarDeps, 'coupons'>,
  ctx: ExecutionContext,
  precoDoPlanoCents: number,
  entrada: SubscribeInput,
  jaUsado: string | null,
): Promise<Extract<CouponApplication, { status: 'applied' }> | null> {
  if (jaUsado !== null) {
    if (entrada.couponCode === undefined) return null
    throw AppError.validation(
      'O cupom vale só na primeira mensalidade, e esta loja já usou o dela.',
    )
  }

  const resgate = await deps.coupons.redemptionOf(ctx.companyId)
  const code = entrada.couponCode ?? resgate?.code
  if (code === undefined) return null

  const aplicado = await previewCouponForCompany(
    { coupons: deps.coupons, precoDoPlanoCents },
    { companyId: ctx.companyId, code },
  )
  if (aplicado.status === 'rejected') throw AppError.validation(aplicado.rejection.message)

  if (resgate === undefined) await deps.coupons.recordRedemption(aplicado.code, ctx.companyId)
  return aplicado
}

export type FaturaDeps = {
  readonly subscriptions: SubscriptionRepository
  readonly provider: Pick<SubscriptionProvider, 'openInvoice' | 'invoiceStatus'>
  readonly politica: PoliticaDeAssinatura
}

/**
 * A fatura a pagar agora, com o Pix — ou `null`, quando nao ha nada em aberto
 * (ou a loja ainda nao escolheu plano).
 *
 * Qualquer papel que escreve pode ver e pagar: a loja restrita precisa pagar
 * para voltar, e o Pix nao decide nada sozinho.
 */
export async function faturaEmAberto(
  deps: Pick<FaturaDeps, 'subscriptions' | 'provider'>,
  ctx: ExecutionContext,
): Promise<SubscriptionInvoice | null> {
  const vinculo = await deps.subscriptions.providerSubscriptionIdOf(ctx.companyId)
  if (vinculo === null) return null
  return deps.provider.openInvoice(vinculo)
}

/**
 * A situacao de uma fatura, enquanto o QR esta aberto na tela.
 *
 * Paga, a loja e ativada AQUI MESMO, sem esperar o aviso do provedor: a
 * confirmacao veio do provedor, consultado com a NOSSA chave, e a fatura foi
 * conferida como desta loja (`invoiceStatus` recebe a recorrencia dela). O
 * aviso que chegar depois encontra a loja ja ativa e nao muda nada — a mesma
 * transicao, idempotente.
 */
export async function situacaoDaFatura(
  deps: FaturaDeps,
  ctx: ExecutionContext,
  invoiceId: string,
): Promise<SubscriptionInvoiceStatus> {
  const vinculo = await deps.subscriptions.providerSubscriptionIdOf(ctx.companyId)
  if (vinculo === null) return 'cancelled'

  const fatura = await deps.provider.invoiceStatus(vinculo, invoiceId)
  if (fatura.status !== 'paid') return fatura.status

  const atual = await deps.subscriptions.findByCompany(ctx.companyId)
  if (atual === undefined) return fatura.status
  const transicao = avancar(paraDecidir(atual), { tipo: 'pago' }, deps.politica)
  if (transicao.mudou) {
    await deps.subscriptions.updateStatus({
      companyId: ctx.companyId,
      status: transicao.status,
      restrictedAt: null,
      cancelledAt: null,
      updatedAt: ctx.now,
    })
  }
  /* O vencimento anda junto: sem isto, a tela diria "em dia" com o vencimento
     de um mes que ja foi pago, ate o aviso do provedor chegar — NR-261. */
  if (fatura.dueDate !== null && transicao.status === 'active') {
    const proximo = vencimentoDepoisDePagar(atual.nextDueDate, fatura.dueDate)
    if (proximo !== atual.nextDueDate) {
      await deps.subscriptions.setNextDueDate({
        companyId: ctx.companyId,
        nextDueDate: proximo,
        updatedAt: ctx.now,
      })
    }
  }
  return fatura.status
}
