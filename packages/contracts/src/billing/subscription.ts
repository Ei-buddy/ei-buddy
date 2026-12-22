import { z } from 'zod'
import {
  dateSchema,
  dateTimeSchema,
  idSchema,
  moneyCentsSchema,
  rateSchema,
} from '../common/primitives.js'

/**
 * Assinatura do SaaS — a NOSSA mensalidade. RF-110 a RF-118.
 *
 * Contrato entre `core` e o adapter `billing`, pelo mesmo motivo estrutural do
 * gateway de pagamento: `adapter-nao-importa-core` proibe `billing` de
 * conhecer `core`, entao o vocabulario comum mora aqui.
 *
 * **Nao confundir com `payment/gateway.ts`.** La e o dinheiro do LOJISTA —
 * Pix, boleto e cartao das vendas dele, que caem na subconta dele. Aqui e a
 * mensalidade que ele paga para nos, na conta-pai. Sao dois adapters para um
 * possivel mesmo fornecedor porque sao dois problemas de negocio: se a
 * mensalidade migrar de provedor amanha, a cobranca das vendas nao e afetada.
 */

/**
 * Os cinco estados, e so eles
 * ([fluxos.md](../../../../docs/arquitetura/fluxos.md#assinatura-e-bloqueio-por-inadimplência)).
 *
 * | Estado       | O que significa                             | Escreve? |
 * | ------------ | ------------------------------------------- | -------- |
 * | `trial`      | testando, ainda sem plano                   | sim      |
 * | `active`     | plano contratado e em dia                   | sim      |
 * | `overdue`    | cobranca venceu; tolerancia correndo        | **sim**  |
 * | `restricted` | tolerancia esgotada                         | nao      |
 * | `cancelled`  | encerrada pelo lojista                      | nao      |
 *
 * **`overdue` ainda escreve, e isso nao e descuido.** Entre o vencimento e o
 * bloqueio existe um prazo de tolerancia inteiro (RF-116), e ele so serve para
 * alguma coisa se a loja continuar funcionando durante ele. Bloquear no
 * vencimento seria nao ter tolerancia nenhuma.
 */
export const subscriptionStatusSchema = z.enum(
  ['trial', 'active', 'overdue', 'restricted', 'cancelled'],
  { error: 'Estado de assinatura inválido.' },
)
export type SubscriptionStatus = z.infer<typeof subscriptionStatusSchema>

/**
 * Restrita **nao** e bloqueio total — RF-117, RF-126.
 *
 * Ler e exportar continuam valendo. Sequestrar o dado do lojista para forcar
 * pagamento contradiz o principio 5 da visao do produto e transforma um
 * cliente inadimplente num detrator — e o dado e dele, nao nosso.
 *
 * Exportado como funcao, e nao como lista de estados espalhada pelas telas:
 * quem pergunta "pode criar lancamento?" pergunta em um lugar so, e um estado
 * novo no enum nao deixa seis telas decidindo cada uma por conta.
 */
export function podeEscrever(status: SubscriptionStatus): boolean {
  return status === 'trial' || status === 'active' || status === 'overdue'
}

/** Ler e exportar valem em TODOS os estados. A funcao existe para dizer isso. */
export function podeLer(): boolean {
  return true
}

/**
 * O plano.
 *
 * `code` e texto e nao ha tabela `plans` — a `subscriptions.plan_code` guarda
 * a string. Um catalogo de planos em banco pagaria por si quando houvesse
 * preco por loja; com uma tabela de precos que muda por release, ele so
 * adicionaria uma migration a cada ajuste.
 */
export const planSchema = z
  .object({
    code: z
      .string()
      .trim()
      .min(1, 'Código do plano obrigatório.')
      .max(40, 'Código do plano muito longo.'),
    name: z.string().trim().min(1, 'Nome do plano obrigatório.').max(80, 'Nome muito longo.'),
    monthlyPriceCents: moneyCentsSchema.refine((v) => v > 0, {
      message: 'Plano sem preço não é plano. Para liberar sem cobrar, use o período de teste.',
    }),
  })
  .strict()

export type Plan = z.infer<typeof planSchema>

/**
 * Quem indicou — ADR-0013.
 *
 * Nao e o tipo de desconto: o desconto de quem RESGATA e sempre percentual,
 * igual nos dois casos. O que muda e o beneficio de quem INDICOU (comissao
 * recorrente para o parceiro, credito de mes gratis para o lojista), e isso
 * nao atravessa esta porta.
 *
 * Lido da FK preenchida no banco, nunca de um campo que quem cadastra escolhe.
 */
export const couponReferrerKindSchema = z.enum(['partner', 'lojista'], {
  error: 'Tipo de cupom inválido.',
})
export type CouponReferrerKind = z.infer<typeof couponReferrerKindSchema>

/**
 * Por que o cupom foi recusado — RF-115.
 *
 * O requisito pede o **motivo exato**, e nao "cupom invalido": as acoes de
 * quem le sao diferentes — conferir a digitacao, esperar a aprovacao, pedir
 * outro codigo, ou desistir porque alguem chegou antes.
 *
 * Espelha o `reason` de `coupon_lookup` (migration 0024). A decisao mora no
 * SQL, e nao aqui, porque a consulta e PUBLICA por codigo: devolver as colunas
 * cruas transformaria a funcao num contador de resgates de qualquer codigo que
 * alguem adivinhe.
 */
export const couponRejectionCodeSchema = z.enum([
  /** Nao existe, foi digitado errado, ou foi apagado. */
  'not_found',
  /** Existia e foi revogado por quem o emitiu. */
  'revoked',
  /** Cupom de parceiro que ainda nao foi aprovado — pode vir a valer. */
  'inactive',
  /** Passou da validade de calendario. */
  'expired',
  /** A cota acabou — alguem chegou antes. */
  'exhausted',
  /**
   * A loja ja usou OUTRO cupom, no cadastro — NR-278. Nao vem de
   * `coupon_lookup`, que nao sabe quem pergunta: vem do resgate da empresa.
   */
  'already_redeemed',
])
export type CouponRejectionCode = z.infer<typeof couponRejectionCodeSchema>

/**
 * O que `coupon_lookup` devolve — e so isso.
 *
 * **Nao e a linha da tabela `coupons`.** A tabela tem RLS forcada sem
 * politica permissiva (migration 0014), e o unico caminho de leitura e aquela
 * funcao. Modelar a tabela aqui seria descrever algo que ninguem consegue ler.
 *
 * `referrerLabel` e o nome de quem indicou, para a tela dizer "indicado por
 * Barbearia do Ze" — e o unico texto que sai da consulta publica. PIX e
 * mensagem da candidatura nunca saem.
 */
export const couponLookupSchema = z
  .object({
    couponId: idSchema,
    kind: couponReferrerKindSchema,
    referrerLabel: z.string().min(1),
    /** Verdadeiro so quando `reason` e `ok`. Vem calculado do mesmo SQL. */
    active: z.boolean(),
    /** Pontos por cem: `30` = 30%. Sempre percentual (ADR-0013). */
    discountPercent: rateSchema,
    reason: z.union([z.literal('ok'), couponRejectionCodeSchema]),
  })
  .strict()

export type CouponLookup = z.infer<typeof couponLookupSchema>

/**
 * O resultado de aplicar um cupom.
 *
 * Uniao discriminada pela mesma razao do estorno e da nota: recusa e
 * RESULTADO, nao excecao. Cupom expirado e resposta normal de um campo de
 * texto livre, e a tela precisa mostrar o motivo — nao capturar um throw.
 *
 * `finalCents` vem calculado, e nao so o desconto: RF-114 pede o **valor
 * final antes da confirmacao**, e deixar a subtracao para a tela e onde um
 * arredondamento diferente por tela nasce.
 */
export const couponApplicationSchema = z.discriminatedUnion('status', [
  z
    .object({
      status: z.literal('applied'),
      couponId: idSchema,
      code: z.string().min(1),
      discountCents: moneyCentsSchema,
      finalCents: moneyCentsSchema,
      /**
       * Em quantos ciclos o desconto vale.
       *
       * A ADR-0013 fixa **um**, e o numero vem explicito assim mesmo: a tela
       * precisa dizer qual e, ou o lojista assina esperando desconto para
       * sempre. Deixa-lo implicito no codigo faria a mensagem ser escrita a
       * mao em cada tela.
       */
      cycles: z.number().int().positive(),
    })
    .strict(),
  z
    .object({
      status: z.literal('rejected'),
      rejection: z.object({ code: couponRejectionCodeSchema, message: z.string().min(1) }).strict(),
    })
    .strict(),
])

export type CouponApplication = z.infer<typeof couponApplicationSchema>

/**
 * Conferir um cupom de indicacao no cadastro — RF-114, RF-115.
 *
 * Irmao do `couponApplicationSchema`, SEM os valores: no cadastro ainda nao ha
 * preco (QST-002), e um "R$ 0,00 de desconto" seria pior que nenhum numero. A
 * tela diz quem indicou e o percentual; o valor em reais aparece quando a
 * assinatura existir.
 */
export const couponCheckSchema = z.discriminatedUnion('status', [
  z
    .object({
      status: z.literal('valid'),
      code: z.string().min(1),
      referrerLabel: z.string().min(1),
      discountPercent: rateSchema,
    })
    .strict(),
  z
    .object({
      status: z.literal('rejected'),
      rejection: z.object({ code: couponRejectionCodeSchema, message: z.string().min(1) }).strict(),
    })
    .strict(),
])

export type CouponCheck = z.infer<typeof couponCheckSchema>

/** O codigo como vem da tela: com espaco, em minuscula — quem normaliza e o core. */
export const couponCodeInputSchema = z.string().trim().min(1, 'Informe o cupom.').max(40)

/** A assinatura como o sistema a conhece — espelha `subscriptions`. */
export const subscriptionSchema = z
  .object({
    companyId: idSchema,
    planCode: z.string().min(1),
    status: subscriptionStatusSchema,
    /** Preenchido enquanto `status = trial`. */
    trialEndsAt: dateTimeSchema.nullable(),
    /**
     * O fim do que a loja ja pagou, quando ela pede para cancelar: `cancelledAt`
     * preenchido e `status` ainda vivo quer dizer "funciona ate aqui" — NR-305.
     */
    currentPeriodEndsAt: dateTimeSchema.nullable(),
    couponId: idSchema.nullable(),
    /** Quando o bloqueio ocorreu. Nulo fora de `restricted`. */
    restrictedAt: dateTimeSchema.nullable(),
    /** Quando a loja pediu para cancelar. */
    cancelledAt: dateTimeSchema.nullable(),
    nextDueDate: dateSchema.nullable(),
  })
  .strict()

export type Subscription = z.infer<typeof subscriptionSchema>

/**
 * O aviso da mensalidade que vale HOJE — RF-111, RF-116, NR-262.
 *
 * Vem do servidor porque depende dos prazos (QST-002), que so ele conhece: a
 * faixa do painel, o app e o e-mail precisam dizer o mesmo dia.
 */
export const subscriptionNoticeKindSchema = z.enum([
  /** O teste esta acabando e nenhum plano foi escolhido. */
  'trial_ending',
  /** A fatura vence nos proximos dias. */
  'invoice_due',
  /** Venceu, dentro da tolerancia. */
  'overdue',
  /** A tolerancia acabou: os ultimos dias antes do bloqueio. */
  'block_soon',
  /** Bloqueada. */
  'restricted',
])
export type SubscriptionNoticeKind = z.infer<typeof subscriptionNoticeKindSchema>

export const subscriptionNoticeSchema = z
  .object({
    kind: subscriptionNoticeKindSchema,
    /**
     * O ultimo dia do que o aviso trata: do teste, para pagar, ou de acesso
     * antes do bloqueio. Nulo para quem ja esta bloqueado.
     */
    date: dateSchema.nullable(),
    /** Dias ate `date`; zero e "hoje". */
    daysLeft: z.number().int().min(0),
  })
  .strict()
export type SubscriptionNotice = z.infer<typeof subscriptionNoticeSchema>

/**
 * A situacao da assinatura como a TELA da loja a recebe — NR-216, RF-117.
 *
 * Antes a web lia o estado do armazenamento do navegador (um valor que so o
 * proprio cadastro escrevia) e a tela de assinatura nunca via o servidor.
 *
 * `canWrite` vem calculado pelo servidor, com `podeEscrever`, para web, app e
 * assistente perguntarem a MESMA coisa no mesmo lugar. `subscription` nula e
 * empresa sem assinatura nenhuma — o caso de toda loja enquanto o preco e os
 * prazos (QST-002) nao estao configurados — e ela escreve.
 */
export const subscriptionViewOutputSchema = z
  .object({
    subscription: subscriptionSchema.nullable(),
    status: subscriptionStatusSchema.nullable(),
    canWrite: z.boolean(),
    /** O que a loja precisa saber hoje, ou nulo. Calculado pelo servidor. */
    notice: subscriptionNoticeSchema.nullable(),
  })
  .strict()

export type SubscriptionViewOutput = z.infer<typeof subscriptionViewOutputSchema>

/* -------------------------------------------------------------------------
 * Planos, assinar e pagar a mensalidade — NR-063, NR-075
 * ---------------------------------------------------------------------- */

/**
 * Os codigos dos planos. Lista fechada: o plano decide o valor cobrado, e um
 * codigo livre vindo da tela seria um preco escolhido pelo cliente.
 */
export const planCodeSchema = z.enum(['completo', 'uma-nota', 'sem-nota'], {
  error: 'Plano inválido.',
})
export type PlanCode = z.infer<typeof planCodeSchema>

/** O plano como a tela mostra: o preco e o que ele inclui. */
export const planOfferSchema = planSchema
  .extend({
    code: planCodeSchema,
    /** Uma linha: o que muda entre um plano e outro. */
    description: z.string().min(1),
  })
  .strict()
export type PlanOffer = z.infer<typeof planOfferSchema>

/**
 * Os tres planos — QST-002, respondida em 2026-11-15.
 *
 * Todos tem todos os modulos e o assistente; o que muda e a nota fiscal.
 * **A confirmar com produto** (a propria QST-002 registra): quem paga R$ 79 e
 * quem paga R$ 89. A leitura adotada aqui e a mais literal — R$ 89 emite os
 * dois tipos de nota, R$ 79 um deles, R$ 69 nenhum —, e o plano ainda NAO
 * bloqueia a emissao: a escolha e do lojista, e a trava por plano e outra
 * tarefa, que so faz sentido depois da confirmacao.
 */
export const PLANOS: readonly PlanOffer[] = [
  {
    code: 'completo',
    name: 'Completo',
    monthlyPriceCents: 8900,
    description: 'NFC-e e NFS-e',
  },
  {
    code: 'uma-nota',
    name: 'Com nota fiscal',
    monthlyPriceCents: 7900,
    description: 'NFC-e ou NFS-e',
  },
  {
    code: 'sem-nota',
    name: 'Sem nota fiscal',
    monthlyPriceCents: 6900,
    description: 'Sem emissão de nota fiscal',
  },
]

/** O plano pelo codigo; `undefined` para codigo que nao e de plano. */
export function planoPorCodigo(code: string): PlanOffer | undefined {
  return PLANOS.find((p) => p.code === code)
}

/** O que a tela manda para assinar — RF-112, RF-114. */
export const subscribeInputSchema = z
  .object({
    planCode: planCodeSchema,
    /** Opcional. Desconto no primeiro ciclo (ADR-0013). */
    couponCode: couponCodeInputSchema.optional(),
  })
  .strict()
export type SubscribeInput = z.infer<typeof subscribeInputSchema>

/**
 * A pagina de planos — NR-075.
 *
 * `available` diz se a cobranca esta ligada neste servidor (chave do Asaas e
 * prazos configurados). Desligada, a tela mostra os planos mas nao oferece
 * "Assinar": um botao que so pode falhar ensina o lojista a nao confiar nele.
 */
export const subscriptionPlansOutputSchema = z
  .object({
    available: z.boolean(),
    plans: z.array(planOfferSchema),
    subscription: subscriptionSchema.nullable(),
    /**
     * O cupom do cadastro, enquanto ele ainda vale: a primeira mensalidade nao
     * foi gerada — NR-278. Nulo sem cupom, ou depois de o plano ser escolhido.
     */
    signupCoupon: z
      .object({ code: z.string().min(1), discountPercent: rateSchema })
      .strict()
      .nullable(),
  })
  .strict()
export type SubscriptionPlansOutput = z.infer<typeof subscriptionPlansOutputSchema>

/**
 * A situacao de uma fatura da mensalidade.
 *
 * `paid` cobre "recebido" e "confirmado" do provedor: para quem pagou, os dois
 * sao "paguei". `cancelled` cobre estorno e cobranca removida.
 */
export const subscriptionInvoiceStatusSchema = z.enum(['pending', 'overdue', 'paid', 'cancelled'])
export type SubscriptionInvoiceStatus = z.infer<typeof subscriptionInvoiceStatusSchema>

/** O Pix de uma fatura: o "copia e cola" e a imagem do QR, prontos do provedor. */
export const invoicePixSchema = z
  .object({
    /** O BR Code. A tela nunca monta este texto: vem pronto do provedor. */
    payload: z.string().min(1),
    /** PNG em base64, sem o prefixo `data:`. */
    qrCodePng: z.string().min(1),
    expiresAt: z.string().min(1).nullable(),
  })
  .strict()
export type InvoicePix = z.infer<typeof invoicePixSchema>

/** A fatura em aberto da mensalidade, como a tela recebe. */
export const subscriptionInvoiceSchema = z
  .object({
    invoiceId: idSchema,
    amountCents: moneyCentsSchema,
    dueDate: dateSchema,
    status: subscriptionInvoiceStatusSchema,
    /** Nulo quando o provedor nao gerou Pix para esta fatura. */
    pix: invoicePixSchema.nullable(),
  })
  .strict()
export type SubscriptionInvoice = z.infer<typeof subscriptionInvoiceSchema>

/** Resposta de "qual fatura esta em aberto": nenhuma tambem e resposta. */
export const openInvoiceOutputSchema = z
  .object({ invoice: subscriptionInvoiceSchema.nullable() })
  .strict()
export type OpenInvoiceOutput = z.infer<typeof openInvoiceOutputSchema>

/* -------------------------------------------------------------------------
 * A fronteira com o provedor
 *
 * Daqui para baixo e o que atravessa a porta `SubscriptionProvider`. Acima e o
 * vocabulario do nosso negocio; abaixo, o minimo para pedir uma recorrencia e
 * entender o que o provedor avisa depois.
 * ---------------------------------------------------------------------- */

export const createSubscriptionRequestSchema = z
  .object({
    companyId: idSchema,
    /**
     * O lojista como CLIENTE nosso, na conta-pai.
     *
     * Nao e o `customers` da loja dele: aqui quem deve somos nos cobrando
     * dele. Confundir os dois faria a mensalidade ser cobrada de um cliente
     * da mercearia.
     */
    customerReference: idSchema,
    planCode: z.string().trim().min(1, 'Plano obrigatório.').max(40),
    /**
     * O valor JA com o desconto do cupom aplicado.
     *
     * A conta e feita antes, de um lado so, porque RF-114 exige mostrar o
     * valor final antes de confirmar: se o provedor recalculasse, a tela
     * prometeria um numero e a fatura traria outro.
     */
    amountCents: moneyCentsSchema.refine((v) => v > 0, {
      message: 'Recorrência de zero não existe.',
    }),
    /** Primeiro vencimento. Os seguintes o provedor gera mensalmente. */
    firstDueDate: dateSchema,
    /**
     * O `company_id`, e nao o `subscriptions.id` — e a escolha importa.
     *
     * E o que o webhook devolve para nos, e e assim que o aviso diz de QUAL
     * loja ele fala. Com o id da assinatura seria preciso uma consulta
     * cross-tenant so para descobrir a empresa: o aviso chega sem contexto de
     * tenant, e a RLS recusa leitura sem ele. Ou seja, custaria uma segunda
     * funcao `SECURITY DEFINER` — mais superficie privilegiada para responder
     * uma pergunta que o proprio aviso pode carregar.
     *
     * Serve como chave porque e UMA assinatura por empresa
     * (`UNIQUE (company_id)`): o `company_id` identifica a recorrencia de
     * forma unica e permanente.
     */
    externalReference: idSchema,
    requestedAt: dateTimeSchema,
  })
  .strict()

export type CreateSubscriptionRequest = z.infer<typeof createSubscriptionRequestSchema>

export const providerSubscriptionSchema = z
  .object({
    /** Vai para `subscriptions.provider_subscription_id`. */
    providerSubscriptionId: idSchema,
    externalReference: idSchema,
    /** Crua, como o provedor a escreve — `subscriptions.provider_status`. */
    providerStatus: z.string().min(1),
    nextDueDate: dateSchema,
  })
  .strict()

export type ProviderSubscription = z.infer<typeof providerSubscriptionSchema>

/**
 * O lojista como cliente da conta-pai — NR-063.
 *
 * Os dados saem do cadastro da EMPRESA, e nao de quem esta logado: quem paga
 * a mensalidade e a loja (o CNPJ), e e ele que vai na nota da nossa cobranca.
 */
export const ensureCustomerRequestSchema = z
  .object({
    /** Vai como `externalReference`: achar de novo o mesmo cliente, sem duplicar. */
    companyId: idSchema,
    name: z.string().trim().min(1).max(120),
    /** So digitos. */
    cpfCnpj: z.string().regex(/^\d{11}$|^\d{14}$/, 'CPF ou CNPJ inválido.'),
    email: z.string().email().nullable(),
    mobilePhone: z.string().nullable(),
  })
  .strict()
export type EnsureCustomerRequest = z.infer<typeof ensureCustomerRequestSchema>

/** A fatura como o provedor a descreve, ja no nosso vocabulario. */
export const providerInvoiceSchema = subscriptionInvoiceSchema
export type ProviderInvoice = SubscriptionInvoice

/**
 * A situacao de UMA fatura, com o vencimento dela — NR-261.
 *
 * O vencimento vem junto porque quem confirma o pagamento precisa mover o
 * proximo vencimento da loja, e so a propria fatura sabe de que mes ela e.
 * Nulo quando a fatura nao existe (ou nao e desta assinatura).
 */
export const providerInvoiceStatusSchema = z
  .object({ status: subscriptionInvoiceStatusSchema, dueDate: dateSchema.nullable() })
  .strict()
export type ProviderInvoiceStatus = z.infer<typeof providerInvoiceStatusSchema>

/**
 * Uma mensalidade que ja foi paga — NR-279.
 *
 * `refunded` e a que voltou (estorno, contestacao): continua na lista, porque e
 * assim que quem registrou o pagamento fica sabendo que ele nao vale mais.
 */
export const settledInvoiceSchema = z
  .object({
    invoiceId: idSchema,
    amountCents: moneyCentsSchema,
    dueDate: dateSchema,
    paidOn: dateSchema,
    refunded: z.boolean(),
  })
  .strict()
export type SettledInvoice = z.infer<typeof settledInvoiceSchema>

/**
 * O que o provedor avisa sobre a mensalidade.
 *
 * So os tipos que movem o estado da assinatura. `paid` ativa (RF-112 — e
 * tambem RF-118, restaurar apos confirmacao), `payment_failed` leva a
 * `overdue` (RF-113), `cancelled` encerra.
 *
 * **Nao existe `pending`.** Cobranca gerada nao e cobranca paga, e tratar uma
 * como a outra libera o acesso de quem nao pagou.
 */
export const subscriptionEventTypeSchema = z.enum([
  'subscription.paid',
  'subscription.payment_failed',
  'subscription.cancelled',
])
export type SubscriptionEventType = z.infer<typeof subscriptionEventTypeSchema>

export const subscriptionEventSchema = z
  .object({
    /**
     * O provedor reentrega o mesmo evento. Sem este id, uma ativacao vira
     * varias — e, em cobranca, varias baixas do mesmo ciclo.
     */
    eventId: idSchema,
    type: subscriptionEventTypeSchema,
    providerSubscriptionId: idSchema,
    externalReference: idSchema.nullable(),
    amountCents: moneyCentsSchema,
    /** Motivo da recusa, para a tela mostrar — RF-113. */
    failureReason: z.string().min(1).nullable(),
    /**
     * O vencimento da fatura de que o aviso fala — NR-063.
     *
     * Paga, o proximo vencimento e um mes depois dele; vencida, e dele que a
     * tolerancia conta (RF-116). Opcional porque aviso antigo, ja na caixa de
     * entrada, nao o trazia.
     */
    dueDate: dateSchema.nullable().optional(),
    occurredAt: dateTimeSchema,
  })
  .strict()

export type SubscriptionEvent = z.infer<typeof subscriptionEventSchema>

/**
 * Leitura do webhook — mesmos quatro casos do gateway de pagamento, e pelo
 * mesmo motivo: cada um pede um codigo HTTP diferente, e assinatura invalida
 * **nao** responde 200 (200 ensina o atacante que o corpo foi aceito).
 */
export const subscriptionWebhookResultSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('accepted'), event: subscriptionEventSchema }).strict(),
  z.object({ status: z.literal('ignored'), reason: z.string().min(1) }).strict(),
  z.object({ status: z.literal('invalid_signature') }).strict(),
  z.object({ status: z.literal('malformed'), reason: z.string().min(1) }).strict(),
])

export type SubscriptionWebhookResult = z.infer<typeof subscriptionWebhookResultSchema>
