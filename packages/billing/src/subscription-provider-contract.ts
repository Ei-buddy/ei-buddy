import {
  providerInvoiceSchema,
  providerSubscriptionSchema,
  subscriptionWebhookResultSchema,
  type CreateSubscriptionRequest,
  type EnsureCustomerRequest,
  type ProviderInvoice,
  type ProviderInvoiceStatus,
  type ProviderSubscription,
  type SettledInvoice,
  type SubscriptionWebhookResult,
} from '@na-regua/contracts'
import { describe, expect, it } from 'vitest'

/**
 * Suite de contrato da porta `SubscriptionProvider`.
 *
 * Nao conhece o falso, so a porta — e a promessa de que falso e real satisfazem
 * a mesma suite. Quando o adapter Asaas entrar, ele passa por aqui ou nao e
 * substituivel.
 *
 * Fica de fora, de proposito, tudo que exige o segredo do webhook do adapter
 * e a injecao de falha do provedor. O que **nao** fica de fora e assinatura
 * invalida: isso e propriedade universal.
 */

export type ProvedorSobTeste = {
  createSubscription(request: CreateSubscriptionRequest): Promise<ProviderSubscription>
  cancelSubscription(request: {
    companyId: string
    providerSubscriptionId: string
    reason: string
    requestedAt: string
  }): Promise<void>
  readWebhook(rawBody: string, signature: string): SubscriptionWebhookResult
  ensureCustomer(request: EnsureCustomerRequest): Promise<string>
  openInvoice(providerSubscriptionId: string): Promise<ProviderInvoice | null>
  invoiceStatus(providerSubscriptionId: string, invoiceId: string): Promise<ProviderInvoiceStatus>
  settledInvoices(providerSubscriptionId: string): Promise<readonly SettledInvoice[]>
  referenceOf(providerSubscriptionId: string): Promise<string | null>
  discountFirstInvoice(providerSubscriptionId: string, finalCents: number): Promise<void>
  changePlan(
    providerSubscriptionId: string,
    plano: { readonly planCode: string; readonly amountCents: number },
  ): Promise<void>
}

export function clienteDaLoja(
  sobrescreve: Partial<EnsureCustomerRequest> = {},
): EnsureCustomerRequest {
  return {
    companyId: EMPRESA,
    name: 'Loja da Claudia LTDA',
    cpfCnpj: '11222333000181',
    email: 'loja@exemplo.com.br',
    mobilePhone: '41999990000',
    ...sobrescreve,
  }
}

const EMPRESA = 'empresa-1'
const OUTRA_EMPRESA = 'empresa-2'
const AGORA = '2026-09-19T13:00:00.000Z'

export function pedidoDeAssinatura(
  sobrescreve: Partial<CreateSubscriptionRequest> = {},
): CreateSubscriptionRequest {
  return {
    companyId: EMPRESA,
    customerReference: 'cus_lojista_1',
    planCode: 'essencial',
    amountCents: 8900,
    firstDueDate: '2026-10-05',
    externalReference: 'assinatura-1',
    requestedAt: AGORA,
    ...sobrescreve,
  }
}

export function verificarContratoDeAssinatura(nome: string, criar: () => ProvedorSobTeste): void {
  describe(`contrato SubscriptionProvider — ${nome}`, () => {
    it('cria a recorrencia e devolve o que a nossa tabela precisa', async () => {
      const provedor = criar()

      const r = await provedor.createSubscription(pedidoDeAssinatura())

      expect(() => providerSubscriptionSchema.parse(r)).not.toThrow()
      expect(r.externalReference).toBe('assinatura-1')
      expect(r.nextDueDate).toBe('2026-10-05')
      expect(r.providerSubscriptionId.length).toBeGreaterThan(0)
    })

    it('criar a recorrencia nao diz que o lojista pagou', async () => {
      const provedor = criar()

      const r = await provedor.createSubscription(pedidoDeAssinatura())

      /*
       * A versao anterior deste teste afirmava `providerStatus !== 'ACTIVE'`,
       * e falhou contra o Asaas de verdade — onde uma assinatura recem-criada
       * E `ACTIVE`. E ela esta certa: a RECORRENCIA esta ativa, o PAGAMENTO
       * nao aconteceu. O teste confundia as duas coisas.
       *
       * A garantia real e estrutural: nao existe, no retorno, nenhum campo do
       * NOSSO vocabulario que signifique "pago". Quem ativa o acesso e o
       * evento `subscription.paid`, e nao ha atalho.
       */
      expect(Object.keys(r).sort()).toEqual(
        ['externalReference', 'nextDueDate', 'providerStatus', 'providerSubscriptionId'].sort(),
      )
      /* `providerStatus` e texto CRU do provedor, guardado em
         `provider_status` para auditoria. Quem decidir acesso por ele esta
         lendo o vocabulario errado. */
      expect(typeof r.providerStatus).toBe('string')
    })

    it('pedir a mesma assinatura duas vezes devolve a mesma', async () => {
      const provedor = criar()
      const pedido = pedidoDeAssinatura()

      const primeira = await provedor.createSubscription(pedido)
      const segunda = await provedor.createSubscription(pedido)

      /* Duas recorrencias para um lojista sao ele pagando em dobro todo mes. */
      expect(segunda.providerSubscriptionId).toBe(primeira.providerSubscriptionId)
    })

    it('recusa recorrencia de valor zero', async () => {
      const provedor = criar()

      /* Para liberar sem cobrar existe o periodo de teste. Uma recorrencia de
         zero seria um plano ativo que nunca gera cobranca — e ninguem
         descobriria ate o fim do mes. */
      await expect(
        provedor.createSubscription(pedidoDeAssinatura({ amountCents: 0 })),
      ).rejects.toThrow()
    })

    it('cancelar duas vezes nao e erro', async () => {
      const provedor = criar()
      const criada = await provedor.createSubscription(pedidoDeAssinatura())
      const pedido = {
        companyId: EMPRESA,
        providerSubscriptionId: criada.providerSubscriptionId,
        reason: 'Lojista encerrou',
        requestedAt: AGORA,
      }

      await provedor.cancelSubscription(pedido)

      /* Cancelar o que ja esta cancelado e sucesso: o contrario prenderia o
         lojista a uma cobranca porque a primeira tentativa falhou no meio. */
      await expect(provedor.cancelSubscription(pedido)).resolves.toBeUndefined()
    })

    it('quem cancelou e voltou ganha uma recorrencia nova, com o vencimento pedido', async () => {
      const provedor = criar()
      const antiga = await provedor.createSubscription(pedidoDeAssinatura())
      await provedor.cancelSubscription({
        companyId: EMPRESA,
        providerSubscriptionId: antiga.providerSubscriptionId,
        reason: 'Lojista encerrou',
        requestedAt: AGORA,
      })

      const nova = await provedor.createSubscription(
        pedidoDeAssinatura({ firstDueDate: '2027-03-15' }),
      )

      /* Devolver a cancelada daria a loja um vinculo que nunca mais cobra — e um
         vencimento que ja passou. */
      expect(nova.providerSubscriptionId).not.toBe(antiga.providerSubscriptionId)
      expect(nova.nextDueDate).toBe('2027-03-15')
    })

    it('cancelar assinatura de outra empresa nao faz nada, e nao lanca', async () => {
      const provedor = criar()
      const criada = await provedor.createSubscription(pedidoDeAssinatura())

      await expect(
        provedor.cancelSubscription({
          companyId: OUTRA_EMPRESA,
          providerSubscriptionId: criada.providerSubscriptionId,
          reason: 'Tentativa cega',
          requestedAt: AGORA,
        }),
      ).resolves.toBeUndefined()
    })

    it('recusa webhook com assinatura invalida, sem parsear o corpo', () => {
      const provedor = criar()

      const r = provedor.readWebhook('{"event":"PAYMENT_CONFIRMED"}', 'assinatura-forjada')

      expect(() => subscriptionWebhookResultSchema.parse(r)).not.toThrow()
      /* Nao e 200: responder 200 ensina o atacante que o corpo foi aceito. */
      expect(r.status).toBe('invalid_signature')
    })

    it('o cliente da conta-pai e um so por empresa', async () => {
      const provedor = criar()
      const primeiro = await provedor.ensureCustomer(clienteDaLoja())
      const segundo = await provedor.ensureCustomer(clienteDaLoja())
      /* Dois clientes para a mesma loja partiriam o historico de pagamento. */
      expect(segundo).toBe(primeiro)
      const outro = await provedor.ensureCustomer(clienteDaLoja({ companyId: OUTRA_EMPRESA }))
      expect(outro).not.toBe(primeiro)
    })

    it('a assinatura nova ja tem a primeira fatura em aberto, com Pix', async () => {
      const provedor = criar()
      const criada = await provedor.createSubscription(pedidoDeAssinatura())
      const fatura = await provedor.openInvoice(criada.providerSubscriptionId)

      expect(() => providerInvoiceSchema.parse(fatura)).not.toThrow()
      expect(fatura).toMatchObject({ amountCents: 8900, dueDate: '2026-10-05', status: 'pending' })
      /* O BR Code vem do provedor; a tela nunca monta este texto. */
      expect(fatura?.pix?.payload.length).toBeGreaterThan(0)
      expect(
        await provedor.invoiceStatus(criada.providerSubscriptionId, fatura!.invoiceId),
      ).toEqual({ status: 'pending', dueDate: '2026-10-05' })
    })

    it('o cupom muda so a primeira fatura (ADR-0013: um ciclo)', async () => {
      const provedor = criar()
      const criada = await provedor.createSubscription(pedidoDeAssinatura())
      await provedor.discountFirstInvoice(criada.providerSubscriptionId, 6230)
      const fatura = await provedor.openInvoice(criada.providerSubscriptionId)
      expect(fatura?.amountCents).toBe(6230)
    })

    it('trocar de plano muda o valor da fatura em aberto', async () => {
      const provedor = criar()
      const criada = await provedor.createSubscription(pedidoDeAssinatura())
      await provedor.changePlan(criada.providerSubscriptionId, {
        planCode: 'sem-nota',
        amountCents: 6900,
      })
      const fatura = await provedor.openInvoice(criada.providerSubscriptionId)
      expect(fatura?.amountCents).toBe(6900)
    })

    it('assinatura sem nada pago nao tem mensalidade paga', async () => {
      const p = criar()
      const { providerSubscriptionId } = await p.createSubscription(pedidoDeAssinatura())
      expect(await p.settledInvoices(providerSubscriptionId)).toEqual([])
    })

    it('fatura que nao existe e cancelada, e nao erro', async () => {
      const provedor = criar()
      const criada = await provedor.createSubscription(pedidoDeAssinatura())
      expect(
        await provedor.invoiceStatus(criada.providerSubscriptionId, 'pay_inexistente'),
      ).toEqual({ status: 'cancelled', dueDate: null })
    })

    it('fatura de OUTRA assinatura nao se le por esta', async () => {
      const provedor = criar()
      const minha = await provedor.createSubscription(pedidoDeAssinatura())
      const outra = await provedor.createSubscription(
        pedidoDeAssinatura({ companyId: OUTRA_EMPRESA, externalReference: 'assinatura-2' }),
      )
      const faturaDaOutra = await provedor.openInvoice(outra.providerSubscriptionId)
      /* Ler "paga" pela fatura de outra loja liberaria o acesso errado. */
      expect(
        await provedor.invoiceStatus(minha.providerSubscriptionId, faturaDaOutra!.invoiceId),
      ).toEqual({ status: 'cancelled', dueDate: null })
    })

    it('voltar com OUTRO plano acerta o preco da recorrencia que ja existe', async () => {
      const provedor = criar()
      const primeira = await provedor.createSubscription(pedidoDeAssinatura({ amountCents: 8900 }))
      /* A primeira tentativa parou antes de a nossa tabela saber dela. */
      const segunda = await provedor.createSubscription(
        pedidoDeAssinatura({ planCode: 'sem-nota', amountCents: 6900 }),
      )
      expect(segunda.providerSubscriptionId).toBe(primeira.providerSubscriptionId)
      expect((await provedor.openInvoice(segunda.providerSubscriptionId))?.amountCents).toBe(6900)
    })

    it('diz de quem e a recorrencia, e nulo para a que nao existe', async () => {
      const provedor = criar()
      const criada = await provedor.createSubscription(pedidoDeAssinatura())
      expect(await provedor.referenceOf(criada.providerSubscriptionId)).toBe('assinatura-1')
      expect(await provedor.referenceOf('sub_inexistente')).toBeNull()
    })

    it('recusa webhook sem assinatura nenhuma', () => {
      const provedor = criar()

      expect(provedor.readWebhook('{"event":"PAYMENT_CONFIRMED"}', '').status).toBe(
        'invalid_signature',
      )
    })
  })
}
