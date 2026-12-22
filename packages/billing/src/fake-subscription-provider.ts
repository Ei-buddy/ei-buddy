import {
  createSubscriptionRequestSchema,
  ensureCustomerRequestSchema,
  type CreateSubscriptionRequest,
  type EnsureCustomerRequest,
  type ProviderInvoice,
  type ProviderInvoiceStatus,
  type ProviderSubscription,
  type SettledInvoice,
  type SubscriptionEventType,
  type SubscriptionInvoiceStatus,
  type SubscriptionWebhookResult,
} from '@na-regua/contracts'
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

/**
 * Provedor de assinatura falso — a NOSSA mensalidade, sem rede.
 *
 * Permite construir trial, cobranca, aviso e bloqueio (RF-110 a RF-118) antes
 * de existir conta-pai configurada. Implementa a mesma porta que o real,
 * inclusive os caminhos de erro — e **reproduz as armadilhas do provedor**,
 * porque um falso que nao as reproduz nao protege de nenhuma delas:
 *
 * 1. dinheiro chega decimal (`129.9`) e as vezes string (`"100.00"`);
 * 2. o mesmo evento e reentregue — quem nao guarda `eventId` ativa duas vezes;
 * 3. evento sem `externalReference` acontece, e nao da para adivinhar de quem e.
 */

const SEGREDO_PADRAO = 'segredo-de-assinatura-para-teste'

type Recorrencia = {
  readonly companyId: string
  readonly externalReference: string
  readonly providerSubscriptionId: string
  amountCents: number
  providerStatus: string
  nextDueDate: string
}

/** Uma fatura da recorrencia — NR-063. So a primeira nasce com a assinatura. */
type Fatura = {
  readonly invoiceId: string
  readonly providerSubscriptionId: string
  amountCents: number
  readonly dueDate: string
  status: SubscriptionInvoiceStatus
}

/** PNG de 1x1 transparente: o bastante para a tela desenhar "um QR" no teste. */
const PNG_DE_TESTE =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

export type FakeSubscriptionProviderOptions = {
  readonly webhookSecret?: string
  /**
   * Falha de infraestrutura: credencial invalida, provedor fora do ar. Esta
   * **lanca** — nao e resultado de negocio, e job para retentar.
   */
  readonly falhaDeInfraestrutura?: string
}

export class FakeSubscriptionProvider {
  private readonly porReferencia = new Map<string, Recorrencia>()
  private readonly porProvedor = new Map<string, Recorrencia>()
  private readonly clientes = new Map<string, string>()
  private readonly faturas = new Map<string, Fatura>()
  private sequencia = 0
  /*
   * Prefixo por instancia nos ids: o banco de teste e compartilhado, e a
   * coluna `provider_subscription_id` e unica entre todas as lojas — como o
   * id do Asaas, que nunca se repete. Contar a partir de 1 em cada processo
   * faria a segunda execucao colidir com a primeira.
   */
  private readonly prefixo = randomBytes(3).toString('hex')
  private opcoes: FakeSubscriptionProviderOptions

  constructor(opcoes: FakeSubscriptionProviderOptions = {}) {
    this.opcoes = { webhookSecret: SEGREDO_PADRAO, ...opcoes }
  }

  configurar(opcoes: FakeSubscriptionProviderOptions): void {
    this.opcoes = { ...this.opcoes, ...opcoes }
  }

  async createSubscription(request: CreateSubscriptionRequest): Promise<ProviderSubscription> {
    this.talvezFalhar()
    const validado = createSubscriptionRequestSchema.parse(request)

    /*
     * Idempotencia por referencia externa. Duas recorrencias para um lojista
     * sao ele pagando em dobro todo mes — e descobrindo no extrato, nao aqui.
     */
    const existente = this.porReferencia.get(validado.externalReference)
    if (existente) {
      /* Como no real: quem voltou com outro plano nao fica com o preco antigo. */
      if (existente.amountCents !== validado.amountCents) {
        await this.changePlan(existente.providerSubscriptionId, validado)
      }
      return paraContrato(existente)
    }

    this.sequencia += 1
    const recorrencia: Recorrencia = {
      companyId: validado.companyId,
      externalReference: validado.externalReference,
      providerSubscriptionId: `sub_${this.prefixo}_${String(this.sequencia).padStart(6, '0')}`,
      amountCents: validado.amountCents,
      /* Nasce PENDENTE. Criar a recorrencia nao e o lojista ter pago: quem
         ativa o acesso e o evento `subscription.paid`. */
      providerStatus: 'PENDING',
      nextDueDate: validado.firstDueDate,
    }

    this.porReferencia.set(recorrencia.externalReference, recorrencia)
    this.porProvedor.set(recorrencia.providerSubscriptionId, recorrencia)
    /* Como no Asaas: a recorrencia ja nasce com a primeira fatura gerada. */
    const fatura: Fatura = {
      invoiceId: `pay_${this.prefixo}_${String(this.sequencia).padStart(6, '0')}`,
      providerSubscriptionId: recorrencia.providerSubscriptionId,
      amountCents: recorrencia.amountCents,
      dueDate: recorrencia.nextDueDate,
      status: 'pending',
    }
    this.faturas.set(fatura.invoiceId, fatura)

    return paraContrato(recorrencia)
  }

  /** O cliente da conta-pai, um por empresa — como o real, pelo `companyId`. */
  async ensureCustomer(request: EnsureCustomerRequest): Promise<string> {
    this.talvezFalhar()
    const dados = ensureCustomerRequestSchema.parse(request)
    const existente = this.clientes.get(dados.companyId)
    if (existente !== undefined) return existente
    const id = `cus_${this.prefixo}_${String(this.clientes.size + 1).padStart(6, '0')}`
    this.clientes.set(dados.companyId, id)
    return id
  }

  /** A fatura mais antiga em aberto, com um Pix de teste. */
  async openInvoice(providerSubscriptionId: string): Promise<ProviderInvoice | null> {
    this.talvezFalhar()
    const fatura = [...this.faturas.values()]
      .filter((f) => f.providerSubscriptionId === providerSubscriptionId)
      .filter((f) => f.status === 'pending' || f.status === 'overdue')
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0]
    if (fatura === undefined) return null
    return {
      invoiceId: fatura.invoiceId,
      amountCents: fatura.amountCents,
      dueDate: fatura.dueDate,
      status: fatura.status,
      pix: {
        payload: `00020126PIX-DE-TESTE-${fatura.invoiceId}`,
        qrCodePng: PNG_DE_TESTE,
        expiresAt: null,
      },
    }
  }

  async invoiceStatus(
    providerSubscriptionId: string,
    invoiceId: string,
  ): Promise<ProviderInvoiceStatus> {
    this.talvezFalhar()
    const fatura = this.faturas.get(invoiceId)
    /* Fatura de outra assinatura e "nao existe" para esta — como no real. */
    if (fatura === undefined || fatura.providerSubscriptionId !== providerSubscriptionId) {
      return { status: 'cancelled', dueDate: null }
    }
    return { status: fatura.status, dueDate: fatura.dueDate }
  }

  async settledInvoices(providerSubscriptionId: string): Promise<SettledInvoice[]> {
    this.talvezFalhar()
    return this.faturasDe(providerSubscriptionId)
      .filter((f) => f.status === 'paid' || f.status === 'cancelled')
      .map((f) => ({
        invoiceId: f.invoiceId,
        amountCents: f.amountCents,
        dueDate: f.dueDate,
        paidOn: f.dueDate,
        refunded: f.status === 'cancelled',
      }))
  }

  async referenceOf(providerSubscriptionId: string): Promise<string | null> {
    this.talvezFalhar()
    return this.porProvedor.get(providerSubscriptionId)?.externalReference ?? null
  }

  async discountFirstInvoice(providerSubscriptionId: string, finalCents: number): Promise<void> {
    this.talvezFalhar()
    const primeira = [...this.faturas.values()]
      .filter((f) => f.providerSubscriptionId === providerSubscriptionId && f.status === 'pending')
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0]
    if (primeira === undefined) throw new Error('A primeira fatura da assinatura nao existe.')
    primeira.amountCents = finalCents
  }

  async changePlan(
    providerSubscriptionId: string,
    plano: { readonly planCode: string; readonly amountCents: number },
  ): Promise<void> {
    this.talvezFalhar()
    const recorrencia = this.porProvedor.get(providerSubscriptionId)
    if (recorrencia === undefined) throw new Error('Assinatura inexistente no provedor.')
    recorrencia.amountCents = plano.amountCents
    for (const f of this.faturas.values()) {
      if (f.providerSubscriptionId === providerSubscriptionId && f.status === 'pending') {
        f.amountCents = plano.amountCents
      }
    }
  }

  /** So para teste e desenvolvimento: o lojista pagou esta fatura. */
  pagarFatura(invoiceId: string): void {
    const fatura = this.faturas.get(invoiceId)
    if (fatura !== undefined) fatura.status = 'paid'
  }

  /** So para teste: a fatura paga foi estornada. */
  estornarFatura(invoiceId: string): void {
    const fatura = this.faturas.get(invoiceId)
    if (fatura !== undefined) fatura.status = 'cancelled'
  }

  /** So para teste: as faturas de uma recorrencia, como estao agora. */
  faturasDe(providerSubscriptionId: string): readonly Fatura[] {
    return [...this.faturas.values()].filter(
      (f) => f.providerSubscriptionId === providerSubscriptionId,
    )
  }

  async cancelSubscription(request: {
    companyId: string
    providerSubscriptionId: string
    reason: string
    requestedAt: string
  }): Promise<void> {
    this.talvezFalhar()

    const recorrencia = this.porProvedor.get(request.providerSubscriptionId)
    /* Cancelar o que nao existe (ou o que e de outra empresa) e sucesso, e nao
       erro: o contrario prenderia o lojista a uma cobranca porque um
       cancelamento anterior falhou pela metade. */
    if (!recorrencia || recorrencia.companyId !== request.companyId) return

    recorrencia.providerStatus = 'CANCELLED'
    /* Como no real: quem encerrou e voltou ganha uma recorrencia NOVA, e as
       faturas que ainda nao foram pagas vao embora com a antiga. */
    if (this.porReferencia.get(recorrencia.externalReference) === recorrencia) {
      this.porReferencia.delete(recorrencia.externalReference)
    }
    for (const [id, f] of this.faturas) {
      const daRecorrencia = f.providerSubscriptionId === recorrencia.providerSubscriptionId
      if (daRecorrencia && f.status !== 'paid') this.faturas.delete(id)
    }
  }

  readWebhook(rawBody: string, signature: string): SubscriptionWebhookResult {
    /* HMAC sobre o corpo BRUTO, antes de qualquer parse — RNF-028. Depois de
       `JSON.parse` + reserializacao, a ordem das chaves e o espacamento mudam
       os bytes e nenhuma assinatura legitima passaria. */
    if (!this.assinaturaConfere(rawBody, signature)) return { status: 'invalid_signature' }

    let corpo: Record<string, unknown>
    try {
      corpo = JSON.parse(rawBody) as Record<string, unknown>
    } catch {
      return { status: 'malformed', reason: 'Corpo do webhook nao e JSON.' }
    }

    const tipo = TIPOS[String(corpo.event ?? '')]
    if (tipo === undefined) {
      return { status: 'ignored', reason: `Evento ${String(corpo.event ?? '?')} nao interessa.` }
    }

    const assinatura = (corpo.subscription ?? {}) as Record<string, unknown>
    const providerSubscriptionId = String(assinatura.id ?? '')
    if (providerSubscriptionId === '') {
      return { status: 'malformed', reason: 'Webhook sem id de assinatura.' }
    }

    return {
      status: 'accepted',
      event: {
        eventId: String(corpo.id ?? providerSubscriptionId),
        type: tipo,
        providerSubscriptionId,
        externalReference:
          assinatura.externalReference === undefined || assinatura.externalReference === null
            ? null
            : String(assinatura.externalReference),
        amountCents: centavosDeDecimal(assinatura.value),
        failureReason:
          corpo.failureReason === undefined || corpo.failureReason === null
            ? null
            : String(corpo.failureReason),
        occurredAt: String(corpo.dateCreated ?? new Date().toISOString()),
      },
    }
  }

  /** Assina um corpo como o provedor assinaria — para o teste nao duplicar o HMAC. */
  assinar(rawBody: string): string {
    return createHmac('sha256', this.opcoes.webhookSecret ?? SEGREDO_PADRAO)
      .update(rawBody, 'utf8')
      .digest('hex')
  }

  /** Monta um corpo de webhook com `value` DECIMAL, como ele chega de verdade. */
  corpoDeWebhook(entrada: {
    eventId: string
    event: string
    providerSubscriptionId: string
    externalReference?: string | null
    /** Decimal ou string — as duas formas acontecem na mesma API. */
    value: string | number
    failureReason?: string | null
    occurredAt: string
  }): string {
    return JSON.stringify({
      id: entrada.eventId,
      event: entrada.event,
      dateCreated: entrada.occurredAt,
      failureReason: entrada.failureReason ?? null,
      subscription: {
        id: entrada.providerSubscriptionId,
        value: entrada.value,
        externalReference: entrada.externalReference ?? null,
      },
    })
  }

  private assinaturaConfere(rawBody: string, signature: string): boolean {
    const esperada = Buffer.from(this.assinar(rawBody), 'utf8')
    const recebida = Buffer.from(signature, 'utf8')
    /* Tempo constante: `===` vaza, pelo tempo de resposta, o tamanho do
       prefixo correto — e com isso se descobre a assinatura byte a byte. */
    if (esperada.length !== recebida.length) return false
    return timingSafeEqual(esperada, recebida)
  }

  private talvezFalhar(): void {
    if (this.opcoes.falhaDeInfraestrutura) throw new Error(this.opcoes.falhaDeInfraestrutura)
  }
}

export function createFakeSubscriptionProvider(
  opcoes?: FakeSubscriptionProviderOptions,
): FakeSubscriptionProvider {
  return new FakeSubscriptionProvider(opcoes)
}

/**
 * Os mesmos avisos que o adapter real reconhece.
 *
 * A lista sai da tabela de "quais avisos cadastrar" do
 * [fluxo-asaas.md](../../../docs/arquitetura/integracoes/fluxo-asaas.md).
 * `PAYMENT_CREDIT_CARD_CAPTURE_REFUSED` estava aqui e saiu: eu o escrevi sem
 * fonte, e evento inventado num falso e pior que evento faltando — ele faz o
 * teste passar por um caminho que producao nunca percorre.
 */
const TIPOS: Record<string, SubscriptionEventType> = {
  PAYMENT_CONFIRMED: 'subscription.paid',
  PAYMENT_RECEIVED: 'subscription.paid',
  PAYMENT_OVERDUE: 'subscription.payment_failed',
  SUBSCRIPTION_DELETED: 'subscription.cancelled',
}

const paraContrato = (r: Recorrencia): ProviderSubscription => ({
  providerSubscriptionId: r.providerSubscriptionId,
  externalReference: r.externalReference,
  providerStatus: r.providerStatus,
  nextDueDate: r.nextDueDate,
})

/**
 * O decimal do provedor em centavo inteiro.
 *
 * `Math.round` e nao `Math.trunc`: `129.9 * 100` da `12989.999...` em ponto
 * flutuante, e truncar cobraria um centavo a menos todo mes.
 */
export function centavosDeDecimal(valor: unknown): number {
  if (typeof valor !== 'string' && typeof valor !== 'number') return 0
  const numero = Number(valor)
  return Number.isFinite(numero) ? Math.round(numero * 100) : 0
}
