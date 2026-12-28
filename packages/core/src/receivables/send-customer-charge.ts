import type {
  PaymentLink,
  SendChargeInput,
  SendRejectionReason,
  SendTextRequest,
} from '@na-regua/contracts'
import { sendTextRequestSchema } from '@na-regua/contracts'
import { AppError } from '../app-error.js'
import type { CustomerChargeRepository } from '../ports/customer-charge-repository.js'
import { referenciaDaCobranca } from './referencia-da-cobranca.js'
import type { PaymentGateway } from '../ports/payment-gateway.js'
import { assertCanWrite } from '../authorization.js'
import type { ExecutionContext } from '../context.js'
import type { MessageSender } from '../ports/message-sender.js'
import type { ChargeLog, ReceivableQueries } from '../ports/receivable-repository.js'
import type { CompanyRepository, CustomerRepository } from '../ports/registration-repositories.js'
import type { UsageRecorder } from '../ports/usage-events.js'
import {
  contatoParaCobrar,
  textoDaCobrancaAoCliente,
  titulosAbertosDoCliente,
  type TituloAberto,
  type WhatsappConsentReader,
} from './cobranca-do-cliente.js'

export type SendCustomerChargeDeps = {
  readonly receivables: ReceivableQueries
  readonly customers: CustomerRepository
  /**
   * Quem manda a mensagem ao cliente. Ausente = o EiBuddy ainda nao fala com o
   * cliente da loja, e e o caso de hoje: o envio espera um modelo aprovado pela
   * Meta (NR-436, NR-046). Sem ele a cobranca e preparada, com o link, e o
   * resultado diz que nada saiu. Um remetente falso aqui faria a lojista esperar
   * um pagamento que ninguem pediu.
   */
  readonly messages?: MessageSender | undefined
  readonly consents: WhatsappConsentReader
  /**
   * Gateway de pagamento — RF-068, opcional de proposito.
   *
   * Com ele, a cobranca leva um link que o cliente paga em dois toques. Sem
   * ele (loja sem conta de recebimento, provedor fora do ar), a mensagem sai
   * do mesmo jeito com o valor e o vencimento: cobrar sem link e melhor que
   * nao cobrar.
   */
  readonly gateway?: PaymentGateway | undefined
  /** O link falhou. A lojista e avisada pelo resultado; por aqui, o time — NR-439. */
  readonly onPaymentLinkFailure?: ((charge: FailedPaymentLink, cause: unknown) => void) | undefined
  /**
   * Onde a cobranca fica registrada, para o aviso do provedor achar os titulos
   * — RF-068.
   *
   * Opcional junto com o `gateway`: sem link nao ha o que registrar. Com link
   * e sem isto, o cliente pagaria e nenhum titulo baixaria — por isso o caso
   * de uso avisa no retorno quando cai nesse estado, em vez de fingir que
   * cobrou por completo.
   */
  readonly charges?: CustomerChargeRepository | undefined
  /** Onde fica a data e o canal da ultima cobranca de cada titulo — RF-069. */
  readonly chargeLog?: ChargeLog | undefined
  /** Para a mensagem dizer de que loja e. */
  readonly companies?: Pick<CompanyRepository, 'findById'> | undefined
  /** Conta o que aconteceu, depois de gravado — FR-030. Sem ela, nada e medido. */
  readonly usage?: UsageRecorder | undefined
}

/** So identificadores: nome e telefone do cliente nao vao para o log. */
export type FailedPaymentLink = {
  readonly companyId: string
  readonly requestId: string
  readonly externalReference: string
}

type ChargeLink = {
  /** Ausente quando nao houve gateway, ou quando ele falhou. */
  readonly paymentLinkUrl?: string | undefined
  /** Era para ter link, e nao teve. */
  readonly hasLinkFailed?: true | undefined
}

export type SendCustomerChargeResult =
  | (ChargeLink & {
      readonly status: 'sent'
      readonly customerName: string
      readonly amountCents: number
      readonly to: string
    })
  /** Ninguem falou com o cliente: a loja e quem manda, com o link se houver. */
  | (ChargeLink & {
      readonly status: 'not_delivered'
      readonly customerName: string
      readonly amountCents: number
    })
  | {
      readonly status: 'nothing_to_charge'
      readonly customerName: string
    }
  | {
      readonly status: 'rejected'
      readonly customerName: string
      readonly reason: SendRejectionReason
      readonly message: string
    }

/**
 * Disparo pontual de cobranca a um cliente — US-052, RF-107, RF-068, RF-070.
 *
 * Nao e a varredura diaria (`charge-overdue`): aquela enfileira um envio por
 * vencido, esta cobra QUEM o lojista apontou, depois da confirmacao do
 * assistente. Sem divida, informa e nao envia. Sem consentimento, recusa e nao
 * envia — a porta `MessageSender` exige a base, e core e quem verifica.
 */
export async function sendCustomerCharge(
  deps: SendCustomerChargeDeps,
  ctx: ExecutionContext,
  input: SendChargeInput,
): Promise<SendCustomerChargeResult> {
  assertCanWrite(ctx)

  const cliente = await resolverCliente(deps.customers, ctx, input)
  const titulos = await titulosAbertosDoCliente(deps.receivables, ctx.companyId, cliente.id)

  if (titulos.length === 0) {
    return { status: 'nothing_to_charge', customerName: cliente.name }
  }

  const { phone, optedInAt } = await contatoParaCobrar(deps.consents, ctx.companyId, cliente)
  const loja = await deps.companies?.findById(ctx.companyId)

  const amountCents = titulos.reduce((soma, t) => soma + t.amountCents, 0)
  const link = await criarLink(deps, ctx, { customerId: cliente.id, amountCents, titulos })

  if (deps.messages === undefined) {
    return { status: 'not_delivered', customerName: cliente.name, amountCents, ...link }
  }

  const pedido = montarPedido({
    ctx,
    to: phone,
    optedInAt,
    body: textoDaCobrancaAoCliente({
      customerName: cliente.name,
      storeName: loja?.tradeName,
      titulos,
      paymentLinkUrl: link.paymentLinkUrl,
    }),
  })

  const r = await deps.messages.sendText(pedido)
  if (r.status === 'rejected') {
    deps.usage?.record(ctx, 'charge_declined')
    return {
      status: 'rejected',
      customerName: cliente.name,
      reason: r.reason,
      message: r.message,
    }
  }

  deps.usage?.record(ctx, 'charge_sent')

  await registrarUltimaCobranca(deps, ctx, titulos)

  return {
    status: 'sent',
    customerName: cliente.name,
    amountCents,
    to: r.to,
    ...link,
  }
}

/**
 * O link de pagamento, quando da — RF-068.
 *
 * Falha do provedor NAO derruba a cobranca. O lojista pediu para cobrar; o
 * link e uma facilidade em cima disso, e trocar "mensagem sem link" por
 * "nenhuma mensagem" seria piorar o resultado para proteger um detalhe. Mas ela
 * nao some: volta no resultado, para a lojista, e em `onPaymentLinkFailure`,
 * para o time — NR-439.
 *
 * `externalReference` carrega EMPRESA e pedido — ver `referencia-da-cobranca`.
 * A empresa vai junto porque o aviso de pagamento chega sem contexto de tenant,
 * e sem ela a baixa nao teria como achar a cobranca. O pedido garante que
 * reenviar o mesmo pedido reaproveite o link, em vez de criar um segundo para
 * a mesma divida.
 *
 * ## A cobranca e gravada ANTES de pedir o link
 *
 * O provedor pode criar o link e a resposta se perder no caminho. Se o registro
 * so viesse depois, aquele link estaria vivo e nao levaria a titulo nenhum: o
 * cliente paga e nada baixa. Falha de escrita aqui impede o envio, e o lojista
 * tenta de novo.
 */
async function criarLink(
  deps: SendCustomerChargeDeps,
  ctx: ExecutionContext,
  dados: {
    readonly customerId: string
    readonly amountCents: number
    readonly titulos: readonly TituloAberto[]
  },
): Promise<ChargeLink> {
  if (deps.gateway === undefined) return {}

  const externalReference = referenciaDaCobranca(ctx.companyId, ctx.requestId)
  await deps.charges?.registrar({
    companyId: ctx.companyId,
    customerId: dados.customerId,
    externalReference,
    amountCents: dados.amountCents,
    titulos: dados.titulos.map((t) => ({ receivableId: t.id, amountCents: t.amountCents })),
    createdAt: ctx.now,
  })

  /* O vencimento do link e o mais PROXIMO em aberto: usar o mais distante
     daria ao cliente a impressao de que tudo vence la na frente. */
  const vencimento = [...dados.titulos].sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0]
    ?.dueDate

  let link: PaymentLink
  try {
    link = await deps.gateway.createPaymentLink({
      companyId: ctx.companyId,
      externalReference,
      amountCents: dados.amountCents,
      description: 'Pagamento de valores em aberto',
      ...(vencimento === undefined ? {} : { dueDate: vencimento }),
      requestedAt: ctx.now.toISOString(),
    })
  } catch (cause) {
    deps.onPaymentLinkFailure?.(
      { companyId: ctx.companyId, requestId: ctx.requestId, externalReference },
      cause,
    )
    return { hasLinkFailed: true }
  }

  await deps.charges?.saveLink({
    companyId: ctx.companyId,
    externalReference,
    providerLinkId: link.linkId,
    checkoutUrl: link.url,
    savedAt: ctx.now,
  })
  return { paymentLinkUrl: link.url }
}

/**
 * Data e canal em cada titulo da mensagem — RF-069.
 *
 * A mensagem JA saiu. Falhar aqui devolveria erro ao assistente, que diria "nao
 * consegui cobrar" — e o lojista cobraria de novo quem acabou de ser cobrado.
 */
async function registrarUltimaCobranca(
  deps: SendCustomerChargeDeps,
  ctx: ExecutionContext,
  titulos: readonly TituloAberto[],
): Promise<void> {
  try {
    await deps.chargeLog?.recordCharge({
      companyId: ctx.companyId,
      receivableIds: titulos.map((t) => t.id),
      channel: 'whatsapp_eibuddy',
      at: ctx.now,
    })
  } catch {
    /* O que se perde e a data na lista, e nao a cobranca. */
  }
}

async function resolverCliente(
  customers: CustomerRepository,
  ctx: ExecutionContext,
  input: SendChargeInput,
): Promise<{ id: string; name: string; phone: string | null }> {
  if (input.customerId !== undefined) {
    const achado = await customers.findById(ctx.companyId, input.customerId)
    if (achado === undefined) {
      throw AppError.notFound('Não encontramos esse cliente.')
    }
    return { id: achado.id, name: achado.name, phone: achado.phone }
  }

  const parecidos = await customers.findSimilar(ctx.companyId, { phone: input.phone })
  if (parecidos.length === 0) {
    throw AppError.notFound('Não encontramos cliente com esse telefone.')
  }
  if (parecidos.length > 1) {
    throw AppError.validation(
      'Há mais de um cliente com esse telefone. Informe qual deles cobrar.',
      parecidos.map((c) => ({ path: 'customerId', message: c.name })),
    )
  }
  const unico = parecidos[0]
  if (unico === undefined) {
    throw AppError.notFound('Não encontramos cliente com esse telefone.')
  }
  return { id: unico.id, name: unico.name, phone: unico.phone }
}

function montarPedido(input: {
  readonly ctx: ExecutionContext
  readonly to: string
  readonly optedInAt: Date
  readonly body: string
}): SendTextRequest {
  const bruto = {
    companyId: input.ctx.companyId,
    to: input.to,
    consent: {
      basis: 'customer_opt_in' as const,
      recordedAt: input.optedInAt.toISOString(),
    },
    idempotencyKey: input.ctx.idempotencyKey ?? `charge:${input.ctx.requestId}`,
    requestedAt: input.ctx.now.toISOString(),
    body: input.body,
  }
  const parsed = sendTextRequestSchema.safeParse(bruto)
  if (!parsed.success) {
    throw AppError.validation(
      'Não deu para montar o envio. Confira o telefone do cliente e tente de novo.',
    )
  }
  return parsed.data
}
