import { timingSafeEqual } from 'node:crypto'
import {
  createSubscriptionRequestSchema,
  ensureCustomerRequestSchema,
  ErroDeIntegracao,
} from '@na-regua/contracts'
import type {
  CreateSubscriptionRequest,
  EnsureCustomerRequest,
  ProviderInvoice,
  ProviderInvoiceStatus,
  ProviderSubscription,
  SettledInvoice,
  SubscriptionEventType,
  SubscriptionInvoiceStatus,
  SubscriptionWebhookResult,
} from '@na-regua/contracts'
import { motivoDaRecusa } from './asaas-erro.js'

/**
 * Assinatura do SaaS no Asaas — NR-063, ADR-0004.
 *
 * Satisfaz `SubscriptionProvider` (declarada em `core`) estruturalmente: a
 * regra de fronteira proibe `billing` de importar `core`, entao o vocabulario
 * vem de `contracts` — mesmo desenho de `criarGatewayAsaas`.
 *
 * ## Conta-pai, e uma chave so
 *
 * Aqui esta a diferenca que justifica `billing` existir separado de
 * `payments`: la cada loja e uma SUBCONTA com chave propria, porque o dinheiro
 * e dela. Aqui o dinheiro e NOSSO, a conta e uma so, e o "cliente" e o
 * lojista. Por isso a chave e uma string de ambiente e nao uma porta por
 * empresa — resolver chave por `companyId` aqui seria cobrar a mensalidade na
 * conta do proprio lojista.
 *
 * ## Criar a recorrencia nao e o lojista ter pago
 *
 * O POST devolve a assinatura em estado pendente. Quem ativa o acesso e o
 * evento `subscription.paid`, lido no webhook — nunca esta chamada.
 */

export type AmbienteAsaas = 'sandbox' | 'producao'

export type AsaasSubscriptionOptions = {
  readonly ambiente: AmbienteAsaas
  /** Chave da CONTA-PAI (`ASAAS_API_KEY`). Nunca a de uma subconta. */
  readonly apiKey: string
  /**
   * O `authToken` que cadastramos nos webhooks da conta-pai — RNF-028.
   *
   * O Asaas nao assina o corpo: ele repete este mesmo valor no cabecalho
   * `asaas-access-token` de cada aviso. Sem ele o adapter recusa TODO webhook,
   * em vez de aceitar sem conferir.
   */
  readonly webhookAuthToken?: string
  /** Injetavel para teste. Sem isto, o teste falaria com o Asaas de verdade. */
  readonly fetch?: typeof globalThis.fetch
  readonly timeoutMs?: number
  /** A espera entre tentativas. Injetavel para o teste nao dormir. */
  readonly esperar?: (ms: number) => Promise<void>
}

/** Sandbox ou producao do Asaas: `ASAAS_AMBIENTE` manda; sem ela, o `NODE_ENV`. */
export function ambienteDoAsaas(env: {
  readonly ASAAS_AMBIENTE?: AmbienteAsaas | undefined
  readonly NODE_ENV: string
}): AmbienteAsaas {
  return env.ASAAS_AMBIENTE ?? (env.NODE_ENV === 'production' ? 'producao' : 'sandbox')
}

export const URLS_DO_ASAAS: Readonly<Record<AmbienteAsaas, string>> = {
  sandbox: 'https://api-sandbox.asaas.com/v3',
  producao: 'https://api.asaas.com/v3',
}

const TIMEOUT_PADRAO_MS = 15_000

export function criarProvedorDeAssinaturaAsaas(opcoes: AsaasSubscriptionOptions) {
  const buscar = opcoes.fetch ?? globalThis.fetch
  const base = URLS_DO_ASAAS[opcoes.ambiente]
  const timeoutMs = opcoes.timeoutMs ?? TIMEOUT_PADRAO_MS
  const esperar = opcoes.esperar ?? ((ms) => new Promise<void>((ok) => setTimeout(ok, ms)))

  async function chamar(
    caminho: string,
    init: { method: string; body?: unknown } = { method: 'GET' },
  ): Promise<{ ok: boolean; status: number; corpo: Record<string, unknown> }> {
    let resposta: Response
    try {
      resposta = await buscar(`${base}${caminho}`, {
        method: init.method,
        headers: { access_token: opcoes.apiKey, 'content-type': 'application/json' },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        /* `AbortSignal.timeout` e nao um setTimeout solto: o segundo deixa a
           requisicao correndo depois de a promessa rejeitar. */
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (erro) {
      /* Rede fora e demora sao falha do PROVEDOR, e nao nossa: sem esta
         traducao, a tela recebia um 500 generico em vez de "o provedor de
         cobranca nao respondeu". */
      throw new ErroDeIntegracao('O Asaas não respondeu.', {
        provedor: 'asaas',
        operacao: `${init.method} ${semIds(caminho)}`,
        resposta: erro instanceof Error ? erro.message : String(erro),
      })
    }

    const corpo = (await resposta.json().catch(() => ({}))) as Record<string, unknown>
    return { ok: resposta.ok, status: resposta.status, corpo }
  }

  /**
   * Uma lista do Asaas — ou uma excecao, nunca uma lista vazia no lugar do
   * erro (NR-261).
   *
   * Antes, um 500 na busca virava "nao existe nenhuma". Na recorrencia, isso
   * criaria uma SEGUNDA mensalidade para a mesma loja; na fatura, diria a quem
   * deve que nao ha nada a pagar.
   */
  async function listar(caminho: string): Promise<Record<string, unknown>[]> {
    const { ok, status, corpo } = await chamar(caminho)
    if (!ok || !Array.isArray(corpo.data)) {
      throw new ErroDeIntegracao(`O Asaas recusou a consulta (HTTP ${status}).`, {
        provedor: 'asaas',
        operacao: `GET ${semIds(caminho)}`,
        status,
        resposta: corpo,
        motivo: motivoDaRecusa(status, corpo),
      })
    }
    return corpo.data as Record<string, unknown>[]
  }

  const faturasDe = (providerSubscriptionId: string) =>
    listar(`/subscriptions/${encodeURIComponent(providerSubscriptionId)}/payments?limit=100`)

  /** Da mais antiga para a mais nova: e a mais antiga que segura o acesso. */
  const emAberto = (faturas: readonly Record<string, unknown>[]) =>
    faturas
      .filter((p) => p.deleted !== true)
      .filter((p) => ['pending', 'overdue'].includes(situacaoDaFatura(p)))
      .sort((a, b) => String(a.dueDate ?? '').localeCompare(String(b.dueDate ?? '')))

  /**
   * A primeira fatura de uma recorrencia recem-criada. O Asaas a gera em
   * seguida, e nao necessariamente antes de responder o POST: perguntar uma
   * vez so faria o cupom falhar por uma questao de instantes.
   */
  async function primeiraFatura(
    providerSubscriptionId: string,
  ): Promise<Record<string, unknown> | undefined> {
    for (const pausa of [0, 500, 1_000, 2_000]) {
      if (pausa > 0) await esperar(pausa)
      const primeira = emAberto(await faturasDe(providerSubscriptionId))[0]
      if (primeira !== undefined) return primeira
    }
    return undefined
  }

  async function trocarPlano(
    providerSubscriptionId: string,
    plano: { readonly planCode: string; readonly amountCents: number },
  ): Promise<void> {
    const { ok, status, corpo } = await chamar(
      `/subscriptions/${encodeURIComponent(providerSubscriptionId)}`,
      {
        method: 'POST',
        body: {
          value: centavosParaDecimal(plano.amountCents),
          description: `EiBuddy — plano ${plano.planCode}`,
          updatePendingPayments: true,
        },
      },
    )
    if (!ok) {
      throw new ErroDeIntegracao(`O Asaas recusou a troca de plano (HTTP ${status}).`, {
        provedor: 'asaas',
        operacao: 'trocar plano',
        status,
        resposta: corpo,
        motivo: motivoDaRecusa(status, corpo),
      })
    }
  }

  /**
   * A recorrencia ja existente com esta referencia, se houver.
   *
   * E o que torna `createSubscription` idempotente: o Asaas nao tem chave de
   * idempotencia no POST, entao a garantia sai de consultar por
   * `externalReference` antes. Duas recorrencias para um lojista sao ele
   * pagando em dobro todo mes — e descobrindo no extrato, nao aqui.
   */
  async function porReferencia(
    externalReference: string,
  ): Promise<Record<string, unknown> | undefined> {
    const lista = await listar(
      `/subscriptions?externalReference=${encodeURIComponent(externalReference)}`,
    )
    /* Cancelada nao serve como "ja existe": o lojista que encerrou e voltou
       precisa de uma recorrencia nova, nao da carcaca da antiga. */
    return lista.find((s) => s.deleted !== true && String(s.status ?? '') === 'ACTIVE')
  }

  return {
    createSubscription: async (
      request: CreateSubscriptionRequest,
    ): Promise<ProviderSubscription> => {
      /*
       * Valida antes de chamar a rede — e o unico metodo daqui que o faz.
       *
       * `amountCents` chega de um calculo de desconto, e um zero que passasse
       * criaria uma recorrencia que nunca cobra: o lojista usaria o sistema de
       * graca e ninguem descobriria ate o fechamento do mes. O schema recusa
       * antes de o Asaas aceitar.
       */
      const validado = createSubscriptionRequestSchema.parse(request)

      const existente = await porReferencia(validado.externalReference)
      if (existente !== undefined) {
        /*
         * Uma tentativa anterior criou a recorrencia e parou antes de a nossa
         * tabela saber dela. Quem voltou pode ter escolhido OUTRO plano: sem
         * acertar o valor, a tela diria um preco e a fatura cobraria o antigo.
         */
        const id = String(existente.id ?? '')
        if (decimalParaCentavos(existente.value) !== validado.amountCents) {
          await trocarPlano(id, validado)
        }
        /* O vencimento e o da fatura em aberto: o `nextDueDate` do Asaas ja
           anda para o ciclo seguinte quando a primeira fatura e gerada. */
        const aberta = emAberto(await faturasDe(id))[0]
        return {
          providerSubscriptionId: id,
          externalReference: validado.externalReference,
          providerStatus: String(existente.status ?? 'PENDING'),
          nextDueDate: dataOuNulo(aberta?.dueDate) ?? validado.firstDueDate,
        }
      }

      const { ok, status, corpo } = await chamar('/subscriptions', {
        method: 'POST',
        body: {
          customer: validado.customerReference,
          /* `UNDEFINED` deixa o lojista escolher Pix, boleto ou cartao na
             hora de pagar. Fixar um meio aqui decidiria por ele, e o
             recorte da DEC-010 e "mensalidade", nao "mensalidade no
             cartao". */
          billingType: 'UNDEFINED',
          cycle: 'MONTHLY',
          value: centavosParaDecimal(validado.amountCents),
          nextDueDate: validado.firstDueDate,
          description: `EiBuddy — plano ${validado.planCode}`,
          externalReference: validado.externalReference,
        },
      })

      const id = String(corpo.id ?? '')
      if (!ok || id === '') {
        throw new ErroDeIntegracao(`O Asaas recusou a assinatura (HTTP ${status}).`, {
          provedor: 'asaas',
          operacao: 'criar assinatura',
          status,
          resposta: corpo,
          motivo: motivoDaRecusa(status, corpo),
        })
      }

      return {
        providerSubscriptionId: id,
        externalReference: validado.externalReference,
        /* Cru, como o provedor escreve — vai para `provider_status`. Traduzir
           aqui daria a impressao de que o estado DELE manda no acesso do
           lojista, e quem manda e a nossa tabela. */
        providerStatus: String(corpo.status ?? 'PENDING'),
        /* O que PEDIMOS, e nao o que voltou: o `nextDueDate` da resposta e o
           do proximo ciclo a gerar, e a tolerancia conta da primeira fatura. */
        nextDueDate: validado.firstDueDate,
      }
    },

    cancelSubscription: async (request: {
      companyId: string
      providerSubscriptionId: string
      reason: string
      requestedAt: string
    }): Promise<void> => {
      const { ok, status, corpo } = await chamar(
        `/subscriptions/${request.providerSubscriptionId}`,
        {
          method: 'DELETE',
        },
      )

      /*
       * 404 e sucesso: cancelar o que nao existe mais e exatamente o estado
       * desejado. Lancar aqui prenderia o lojista a uma cobranca porque uma
       * tentativa anterior ja tinha funcionado pela metade.
       */
      if (!ok && status !== 404) {
        throw new ErroDeIntegracao(
          `O Asaas recusou o cancelamento da assinatura (HTTP ${status}).`,
          {
            provedor: 'asaas',
            operacao: 'cancelar assinatura',
            status,
            resposta: corpo,
            motivo: motivoDaRecusa(status, corpo),
          },
        )
      }
    },

    /**
     * O lojista como cliente da conta-pai — NR-063.
     *
     * Idempotente pelo `externalReference` (o `company_id`): assinar de novo,
     * trocar de plano ou repetir depois de uma falha de rede acha o MESMO
     * cliente. Dois clientes para uma loja seriam duas fichas de cobranca, e o
     * historico de pagamento dela partido ao meio.
     *
     * `notificationDisabled`: os avisos de cobranca saem do EiBuddy, com a
     * nossa voz. Deixar o Asaas mandar os dele faria o lojista receber dois
     * lembretes diferentes da mesma fatura.
     */
    ensureCustomer: async (request: EnsureCustomerRequest): Promise<string> => {
      const dados = ensureCustomerRequestSchema.parse(request)
      const existentes = await listar(
        `/customers?externalReference=${encodeURIComponent(dados.companyId)}`,
      )
      const vivo = existentes.find((c) => c.deleted !== true)
      if (vivo !== undefined && String(vivo.id ?? '') !== '') return String(vivo.id)

      const { ok, status, corpo } = await chamar('/customers', {
        method: 'POST',
        body: {
          name: dados.name,
          cpfCnpj: dados.cpfCnpj,
          ...(dados.email === null ? {} : { email: dados.email }),
          ...(dados.mobilePhone === null ? {} : { mobilePhone: dados.mobilePhone }),
          externalReference: dados.companyId,
          notificationDisabled: true,
        },
      })
      const id = String(corpo.id ?? '')
      if (!ok || id === '') {
        throw new ErroDeIntegracao(`O Asaas recusou o cadastro do cliente (HTTP ${status}).`, {
          provedor: 'asaas',
          operacao: 'cadastrar cliente',
          status,
          resposta: corpo,
          motivo: motivoDaRecusa(status, corpo),
        })
      }
      return id
    },

    /**
     * A fatura a pagar agora, com o Pix pronto — NR-063.
     *
     * A mais antiga ainda em aberto (vencida antes de pendente, pela data):
     * e ela que segura o acesso, e pagar a do mes que vem deixando a vencida
     * para tras nao destravaria nada. `null` quando nao ha o que pagar.
     *
     * O Pix vem do provedor (`/pixQrCode`) e funciona tambem para cobranca
     * com forma de pagamento em aberto (`UNDEFINED`), que e a nossa. Sem Pix
     * (chave Pix nao cadastrada na conta-pai, por exemplo), a fatura volta sem
     * ele, e a tela diz para falar com o suporte em vez de mostrar QR falso.
     */
    openInvoice: async (providerSubscriptionId: string): Promise<ProviderInvoice | null> => {
      const fatura = emAberto(await faturasDe(providerSubscriptionId))[0]
      if (fatura === undefined) return null

      const id = String(fatura.id ?? '')
      const qr = await chamar(`/payments/${encodeURIComponent(id)}/pixQrCode`)
      const payload = typeof qr.corpo.payload === 'string' ? qr.corpo.payload : ''
      const imagem = typeof qr.corpo.encodedImage === 'string' ? qr.corpo.encodedImage : ''

      return {
        invoiceId: id,
        amountCents: decimalParaCentavos(fatura.value),
        dueDate: String(fatura.dueDate ?? '').slice(0, 10),
        status: situacaoDaFatura(fatura),
        pix:
          qr.ok && payload !== '' && imagem !== ''
            ? { payload, qrCodePng: imagem, expiresAt: textoOuNulo(qr.corpo.expirationDate) }
            : null,
      }
    },

    /**
     * A situacao de UMA fatura — para a tela saber, enquanto o QR esta
     * aberto, se o Pix ja caiu. Fatura que nao existe, ou que nao e desta
     * assinatura, e `cancelled`: nao ha o que pagar nela.
     */
    invoiceStatus: async (
      providerSubscriptionId: string,
      invoiceId: string,
    ): Promise<ProviderInvoiceStatus> => {
      const { ok, status, corpo } = await chamar(`/payments/${encodeURIComponent(invoiceId)}`)
      if (status === 404) return NAO_E_DESTA
      if (!ok) {
        throw new ErroDeIntegracao(`O Asaas não informou a fatura (HTTP ${status}).`, {
          provedor: 'asaas',
          operacao: 'consultar fatura',
          status,
          resposta: corpo,
          motivo: motivoDaRecusa(status, corpo),
        })
      }
      /* A fatura tem de ser DESTA assinatura. Sem a conferencia, uma loja
         informaria o id de uma fatura paga por outra e leria "paga" — e quem
         usa esta resposta para liberar acesso liberaria o errado. */
      if (corpo.deleted === true || String(corpo.subscription ?? '') !== providerSubscriptionId) {
        return NAO_E_DESTA
      }
      return { status: situacaoDaFatura(corpo), dueDate: dataOuNulo(corpo.dueDate) }
    },

    /**
     * As mensalidades pagas, e as que voltaram depois — NR-279.
     *
     * `value`, e nao `netValue`: o que a loja pagou, e nao o que sobra depois da
     * tarifa do Asaas. A data e a do cliente; a do cartao confirmado (que cai
     * depois) e a do credito ficam de reserva, e o vencimento so para a fatura
     * estornada, que perde as outras.
     *
     * Estornada SEM ter sido paga nao existe no Asaas; cobranca apagada, sim, e
     * essa nunca entrou.
     */
    settledInvoices: async (providerSubscriptionId: string): Promise<SettledInvoice[]> =>
      (await faturasDe(providerSubscriptionId))
        .filter((p) => p.deleted !== true)
        .map((p) => ({ p, situacao: situacaoDaFatura(p) }))
        .filter(({ situacao }) => situacao === 'paid' || situacao === 'cancelled')
        .map(({ p, situacao }) => ({
          invoiceId: String(p.id ?? ''),
          amountCents: decimalParaCentavos(p.value),
          dueDate: String(p.dueDate ?? '').slice(0, 10),
          paidOn:
            dataOuNulo(p.clientPaymentDate) ??
            dataOuNulo(p.paymentDate) ??
            dataOuNulo(p.confirmedDate) ??
            String(p.dueDate ?? '').slice(0, 10),
          refunded: situacao === 'cancelled',
        })),

    /**
     * A quem a recorrencia pertence — NR-261. Perguntado so quando o aviso de
     * pagamento chega sem a referencia.
     */
    referenceOf: async (providerSubscriptionId: string): Promise<string | null> => {
      const { ok, status, corpo } = await chamar(
        `/subscriptions/${encodeURIComponent(providerSubscriptionId)}`,
      )
      if (status === 404) return null
      if (!ok) {
        throw new ErroDeIntegracao(`O Asaas não informou a assinatura (HTTP ${status}).`, {
          provedor: 'asaas',
          operacao: 'consultar assinatura',
          status,
          resposta: corpo,
          motivo: motivoDaRecusa(status, corpo),
        })
      }
      return textoOuNulo(corpo.externalReference)
    },

    /**
     * O cupom vale UM ciclo (ADR-0013): o desconto vai na primeira fatura, e
     * nao na recorrencia. Por isso a assinatura nasce pelo preco cheio e so a
     * primeira cobranca e ajustada — senao o desconto valeria para sempre.
     */
    discountFirstInvoice: async (
      providerSubscriptionId: string,
      finalCents: number,
    ): Promise<void> => {
      const primeira = await primeiraFatura(providerSubscriptionId)
      if (primeira === undefined) {
        throw new ErroDeIntegracao('A primeira fatura da assinatura não apareceu no Asaas.', {
          provedor: 'asaas',
          operacao: 'aplicar cupom',
        })
      }
      const atualizada = await chamar(`/payments/${encodeURIComponent(String(primeira.id))}`, {
        method: 'POST',
        body: {
          billingType: 'UNDEFINED',
          value: centavosParaDecimal(finalCents),
          dueDate: String(primeira.dueDate ?? '').slice(0, 10),
        },
      })
      if (!atualizada.ok) {
        throw new ErroDeIntegracao(
          `O Asaas recusou o desconto na primeira fatura (HTTP ${atualizada.status}).`,
          {
            provedor: 'asaas',
            operacao: 'aplicar cupom',
            status: atualizada.status,
            resposta: atualizada.corpo,
            motivo: motivoDaRecusa(atualizada.status, atualizada.corpo),
          },
        )
      }
    },

    /**
     * Troca de plano: muda o valor da recorrencia e das faturas ainda em
     * aberto (`updatePendingPayments`). Sem isso, quem desce de plano pagaria
     * a fatura deste mes pelo preco antigo.
     */
    changePlan: trocarPlano,

    readWebhook: (rawBody: string, signature: string): SubscriptionWebhookResult => {
      /* Token ausente recusa TUDO. Aceitar sem conferir seria transformar
         configuracao faltando em porta aberta — qualquer um postaria
         "mensalidade paga" e a loja bloqueada voltaria a funcionar. */
      if (opcoes.webhookAuthToken === undefined) return { status: 'invalid_signature' }
      if (!tokenConfere(signature, opcoes.webhookAuthToken)) {
        return { status: 'invalid_signature' }
      }

      let corpo: Record<string, unknown>
      try {
        corpo = JSON.parse(rawBody) as Record<string, unknown>
      } catch {
        return { status: 'malformed', reason: 'Corpo do webhook nao e JSON.' }
      }

      const evento = String(corpo.event ?? '')
      const tipo = TIPOS[evento]
      if (tipo === undefined) {
        return { status: 'ignored', reason: `Evento ${evento || '?'} nao interessa.` }
      }

      const pagamento = (corpo.payment ?? {}) as Record<string, unknown>
      const assinatura = (corpo.subscription ?? {}) as Record<string, unknown>

      /*
       * O id da assinatura vem de dois lugares: o aviso de PAGAMENTO carrega
       * `payment.subscription`, o de ASSINATURA carrega `subscription.id`.
       */
      const providerSubscriptionId = String(pagamento.subscription ?? assinatura.id ?? '')

      if (providerSubscriptionId === '') {
        /*
         * Pagamento avulso na conta-pai. Ignorado, e nao malformado: existe e
         * e legitimo (uma cobranca manual nossa, por exemplo) — so nao move
         * assinatura nenhuma. Tratar como erro faria o Asaas reentregar para
         * sempre um aviso que nunca vamos querer.
         */
        return { status: 'ignored', reason: 'Aviso sem assinatura associada.' }
      }

      return {
        status: 'accepted',
        event: {
          eventId: String(corpo.id ?? `${evento}:${providerSubscriptionId}`),
          type: tipo,
          providerSubscriptionId,
          externalReference: textoOuNulo(
            pagamento.externalReference ?? assinatura.externalReference,
          ),
          amountCents: decimalParaCentavos(pagamento.value ?? assinatura.value),
          failureReason: textoOuNulo(corpo.failureReason),
          /* O vencimento da fatura do aviso: dele sai o proximo vencimento
             (paga) ou o inicio da tolerancia (vencida) — NR-063. */
          dueDate: dataOuNulo(pagamento.dueDate),
          occurredAt: String(corpo.dateCreated ?? new Date().toISOString()),
        },
      }
    },
  }
}

/**
 * Os avisos que movem a assinatura, e so eles.
 *
 * A lista sai da tabela de "quais avisos cadastrar" do
 * [fluxo-asaas.md](../../../docs/arquitetura/integracoes/fluxo-asaas.md), e
 * nao de memoria: evento inventado aqui e um `ignored` silencioso em producao,
 * que e indistinguivel de "o provedor nunca avisou".
 *
 * `PAYMENT_CREATED` fica de fora de proposito: cobranca gerada nao e cobranca
 * paga, e trata-la como paga liberaria o acesso de quem so recebeu o boleto.
 *
 * `PAYMENT_REFUNDED` tambem: estorno de um ciclo da mensalidade e assunto
 * nosso com o lojista, nao um estado da assinatura — e nao ha o que decidir
 * sozinho aqui sem uma regra de produto escrita.
 */
const TIPOS: Record<string, SubscriptionEventType> = {
  PAYMENT_CONFIRMED: 'subscription.paid',
  PAYMENT_RECEIVED: 'subscription.paid',
  PAYMENT_OVERDUE: 'subscription.payment_failed',
  SUBSCRIPTION_DELETED: 'subscription.cancelled',
}

/**
 * O decimal do provedor em centavo inteiro.
 *
 * `Math.round` e nao `Math.trunc`: `129.9 * 100` da `12989.999...` em ponto
 * flutuante, e truncar cobraria um centavo a menos todo mes.
 */
function decimalParaCentavos(valor: unknown): number {
  const numero = typeof valor === 'number' ? valor : Number(valor ?? 0)
  return Number.isFinite(numero) ? Math.round(numero * 100) : 0
}

function centavosParaDecimal(centavos: number): number {
  return centavos / 100
}

/** A resposta para fatura que nao existe, foi removida ou e de outra assinatura. */
const NAO_E_DESTA: ProviderInvoiceStatus = { status: 'cancelled', dueDate: null }

/** O caminho sem identificadores nem busca, para o log nao carregar dado de loja. */
function semIds(caminho: string): string {
  return (caminho.split('?')[0] ?? '').replace(/\/(sub|pay|cus)_[^/]+/gu, '/$1_…')
}

/** String nao vazia do provedor, ou `null`. Campo ausente nao vira `"undefined"`. */
function textoOuNulo(valor: unknown): string | null {
  return typeof valor === 'string' && valor.trim() !== '' ? valor : null
}

/**
 * O Asaas autentica webhook com TOKEN ESTATICO, e nao com HMAC — RNF-028.
 *
 * Ele repete, em `asaas-access-token`, o mesmo `authToken` que cadastramos.
 * Comparacao em tempo constante: `===` vazaria, pelo tempo de resposta, quanto
 * do prefixo bateu. O tamanho e conferido antes porque `timingSafeEqual` LANCA
 * com buffers diferentes, e um throw viraria 500 em vez de 401.
 */
function tokenConfere(recebido: string, esperado: string): boolean {
  const a = Buffer.from(recebido.trim(), 'utf8')
  const b = Buffer.from(esperado, 'utf8')
  if (a.length !== b.length || a.length === 0) return false
  return timingSafeEqual(a, b)
}

/**
 * A situacao de uma fatura do Asaas no nosso vocabulario.
 *
 * Recebido, confirmado e recebido em dinheiro sao "paga": para quem pagou,
 * nao ha diferenca. Estorno e chargeback sao "cancelada" — o dinheiro nao
 * ficou conosco. O que o Asaas inventar depois cai em `pending`, que e o
 * estado que NAO libera acesso: errar para esse lado e o seguro.
 */
function situacaoDaFatura(pagamento: Record<string, unknown>): SubscriptionInvoiceStatus {
  const status = String(pagamento.status ?? '')
  if (['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH', 'DUNNING_RECEIVED'].includes(status)) {
    return 'paid'
  }
  if (status === 'OVERDUE' || status === 'DUNNING_REQUESTED') return 'overdue'
  if (status.startsWith('REFUND') || status.startsWith('CHARGEBACK') || status === 'REFUNDED') {
    return 'cancelled'
  }
  return 'pending'
}

/** `AAAA-MM-DD` do provedor, ou `null`. */
function dataOuNulo(valor: unknown): string | null {
  return typeof valor === 'string' && /^\d{4}-\d{2}-\d{2}/.test(valor) ? valor.slice(0, 10) : null
}
