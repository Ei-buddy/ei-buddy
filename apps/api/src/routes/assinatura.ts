import {
  couponCodeInputSchema,
  ErroDeIntegracao,
  idSchema,
  planCodeSchema,
  planoPorCodigo,
  PLANOS,
  subscribeInputSchema,
  type CouponApplication,
  type OpenInvoiceOutput,
  type SubscriptionPlansOutput,
  type SubscriptionViewOutput,
} from '@na-regua/contracts'
import {
  assinar,
  cancelarAssinatura,
  faturaEmAberto,
  getSubscription,
  previewCouponForCompany,
  situacaoDaFatura,
  type AssinarDeps,
  type FaturaDeps,
  type GetSubscriptionDeps,
} from '@na-regua/core'
import { traced } from '@na-regua/observability/node'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { reportRequestError } from '../plugins/error-reporting.js'
import { requireContext } from '../plugins/execution-context.js'
import { validate } from '../plugins/validate.js'
import { LIMITE_DE_ESCRITA } from '../plugins/rate-limit.js'

/**
 * A assinatura da loja — NR-216 (situacao), NR-063 (assinar e pagar).
 *
 * `cobranca` existe so quando o servidor fala com o provedor: chave do Asaas
 * e prazos (QST-002) configurados. Sem ela, os planos aparecem e "Assinar"
 * responde 503 com o motivo — um botao que so pode falhar, escondido atras de
 * um erro generico, ensinaria a loja a nao confiar nele.
 */
export type AssinaturaDeps = GetSubscriptionDeps & {
  readonly cobranca?: AssinarDeps & FaturaDeps
}

const COBRANCA_DESLIGADA = {
  error: {
    code: 'UNAVAILABLE',
    message:
      'A cobrança da assinatura ainda não está ligada. Fale com o suporte para escolher o plano.',
  },
} as const

export function registerAssinaturaRoutes(app: FastifyInstance, deps: AssinaturaDeps): void {
  app.get('/assinatura', async (request, reply) => {
    const ctx = requireContext(request)
    const view = await getSubscription(deps, ctx)
    const corpo: SubscriptionViewOutput = {
      subscription: view.assinatura,
      status: view.status,
      canWrite: view.podeLancar,
      notice: view.aviso,
    }
    return reply.code(200).send(corpo)
  })

  /** Os planos e a assinatura atual — a tela de planos (NR-075). */
  app.get('/assinatura/planos', async (request, reply) => {
    const ctx = requireContext(request)
    const view = await getSubscription(deps, ctx)
    /* O cupom do cadastro, enquanto a primeira mensalidade nao foi gerada —
       NR-278. Depois disso o desconto ja saiu, ou nunca vai sair — tambem para
       quem cancelou e volta (NR-305). */
    const resgate =
      deps.cobranca === undefined ||
      view.assinatura?.nextDueDate != null ||
      view.assinatura?.couponId != null
        ? undefined
        : await deps.cobranca.coupons.redemptionOf(ctx.companyId)
    const corpo: SubscriptionPlansOutput = {
      available: deps.cobranca !== undefined,
      plans: [...PLANOS],
      subscription: view.assinatura,
      signupCoupon:
        resgate === undefined
          ? null
          : { code: resgate.code, discountPercent: resgate.discountPercent },
    }
    return reply.code(200).send(corpo)
  })

  /**
   * Escolher o plano (ou trocar). Limite de escrita: cada chamada fala com o
   * provedor, e repetir o clique nao pode virar uma fila de pedidos la.
   */
  app.post('/assinatura', { config: { rateLimit: LIMITE_DE_ESCRITA } }, async (request, reply) => {
    const cobranca = deps.cobranca
    if (cobranca === undefined) return reply.code(503).send(COBRANCA_DESLIGADA)
    const ctx = requireContext(request)
    const entrada = validate(subscribeInputSchema, request.body)
    return comProvedor(request, reply, async () => {
      const subscription = await traced(assinar)(cobranca, ctx, entrada)
      return reply.code(200).send({ subscription })
    })
  })

  /**
   * Cancelar a mensalidade — RF-152, NR-305. A loja em dia usa ate o fim do
   * periodo pago; o corpo traz a assinatura como ficou, com a data.
   */
  app.delete(
    '/assinatura',
    { config: { rateLimit: LIMITE_DE_ESCRITA } },
    async (request, reply) => {
      const cobranca = deps.cobranca
      if (cobranca === undefined) return reply.code(503).send(COBRANCA_DESLIGADA)
      const ctx = requireContext(request)
      return comProvedor(request, reply, async () => {
        const subscription = await traced(cancelarAssinatura)(cobranca, ctx)
        return reply.code(200).send({ subscription })
      })
    },
  )

  /**
   * O valor final com o cupom, ANTES de assinar — RF-114. Recusa (vencido,
   * esgotado, nao existe) e resposta normal, com o motivo: 200, e nao 4xx.
   */
  app.get('/assinatura/cupom/:codigo', async (request, reply) => {
    const cobranca = deps.cobranca
    if (cobranca === undefined) return reply.code(503).send(COBRANCA_DESLIGADA)
    const ctx = requireContext(request)
    const { codigo } = request.params as { codigo: string }
    const { plano } = request.query as { plano?: string }
    const code = validate(couponCodeInputSchema, codigo)
    const planCode = validate(planCodeSchema, plano)
    const oferta = planoPorCodigo(planCode)!
    const aplicacao: CouponApplication = await previewCouponForCompany(
      { coupons: cobranca.coupons, precoDoPlanoCents: oferta.monthlyPriceCents },
      { companyId: ctx.companyId, code },
    )
    return reply.code(200).send(aplicacao)
  })

  /** A fatura em aberto, com o Pix — ou nenhuma. */
  app.get('/assinatura/fatura', async (request, reply) => {
    const cobranca = deps.cobranca
    if (cobranca === undefined) return reply.code(503).send(COBRANCA_DESLIGADA)
    const ctx = requireContext(request)
    return comProvedor(request, reply, async () => {
      const corpo: OpenInvoiceOutput = { invoice: await traced(faturaEmAberto)(cobranca, ctx) }
      return reply.code(200).send(corpo)
    })
  })

  /**
   * A situacao de uma fatura, enquanto o QR esta aberto. Paga, a loja e
   * ativada aqui mesmo (`situacaoDaFatura`), sem esperar o aviso.
   */
  app.get('/assinatura/fatura/:id', async (request, reply) => {
    const cobranca = deps.cobranca
    if (cobranca === undefined) return reply.code(503).send(COBRANCA_DESLIGADA)
    const ctx = requireContext(request)
    const { id } = request.params as { id: string }
    const invoiceId = validate(idSchema, id)
    return comProvedor(request, reply, async () => {
      const status = await traced(situacaoDaFatura)(cobranca, ctx, invoiceId)
      return reply.code(200).send({ status })
    })
  })
}

/**
 * Provedor fora do ar e INDISPONIBILIDADE, nao bug nosso: 502 com uma mensagem
 * que diz o que fazer, e o detalhe so no log.
 *
 * Provedor que RECUSOU o pedido dizendo por que e outra coisa — RF-113: ate a
 * NR-274 os dois diziam "tente de novo em alguns minutos", e quem tinha o CNPJ
 * recusado tentaria para sempre. O motivo dele chega a tela.
 *
 * O resto (erro de regra, validacao) segue para o tratador de erros.
 */
async function comProvedor(
  request: FastifyRequest,
  reply: FastifyReply,
  fazer: () => Promise<FastifyReply>,
): Promise<FastifyReply> {
  try {
    return await fazer()
  } catch (erro) {
    if (!(erro instanceof ErroDeIntegracao)) throw erro
    request.log.warn({ err: erro }, 'provedor da assinatura recusou ou nao respondeu')
    if (erro.motivo !== undefined) {
      return reply.code(422).send({
        error: {
          code: 'PROVIDER_REFUSED',
          message: `O sistema de cobrança recusou: ${comPonto(erro.motivo)} Nada foi cobrado. Confira os dados da loja em Empresa e tente de novo.`,
        },
      })
    }
    /* A loja tentou pagar e nao conseguiu: o time precisa saber — NR-405. */
    reportRequestError(request, erro)
    return reply.code(502).send({
      error: {
        code: 'PROVIDER_UNAVAILABLE',
        message:
          'Não deu para falar com o sistema de cobrança agora. Tente de novo em alguns minutos.',
      },
    })
  }
}

const comPonto = (texto: string): string => (/[.!?]$/.test(texto) ? texto : `${texto}.`)
