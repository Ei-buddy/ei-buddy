import {
  type CancelInvoiceRequest,
  cancelInvoiceRequestSchema,
  type InvoiceCancellation,
  type InvoiceConsultation,
  type InvoiceIssueResult,
  type IssueInvoiceRequest,
  LOCAL_REJECTION_CODES,
} from '@na-regua/contracts'
import { createFakeInvoiceIssuer, type FakeInvoiceIssuerOptions } from './fake-issuer.js'
import type { InvoiceStore, OnInvoiceIssued } from './invoice-store.js'

/**
 * O emissor falso que LEMBRA das notas no banco — `FISCAL_PROVIDER=fake`, NR-265.
 *
 * O falso de memoria serve ao teste de unidade, e nao ao sistema rodando: o
 * worker emitia na memoria dele, a api perguntava ao banco, e a tela ficava em
 * "processando" para sempre. Nenhum ambiente sem credencial (a maquina do dev, a
 * CI) mostrava uma NFC-e — e foi assim que a nota recusada sem saida passou.
 *
 * Usa a MESMA guarda do emissor real, e portanto as mesmas regras: uma nota por
 * venda, a recusa gravada, o cancelamento por chave.
 */

/**
 * CFOP que a NFC-e aceita e sempre de operacao dentro do estado, e comeca com 5.
 * E a rejeicao 725 da SEFAZ, a mais facil de provocar pela tela: serve para ver
 * a recusa, corrigir o produto e pedir de novo sem credencial nenhuma.
 */
const recusaDaSefaz = (r: IssueInvoiceRequest): FakeInvoiceIssuerOptions['rejeitarCom'] =>
  r.items.some((i) => !i.cfop.startsWith('5'))
    ? { code: '725', message: 'NFC-e com CFOP inválido: use um CFOP de venda dentro do estado.' }
    : undefined

/**
 * O caminho ate o provedor. Cada chamada que no emissor verdadeiro iria a rede
 * passa por aqui, ANTES de a resposta chegar a guarda: e onde a queda e a demora
 * simuladas entram (`packages/provider-faults`, NR-422). Sem ninguem no meio, a
 * resposta volta direto.
 */
export type ProviderPassage = {
  issue(
    request: IssueInvoiceRequest,
    reply: () => Promise<InvoiceIssueResult>,
  ): Promise<InvoiceIssueResult>
  consult(
    request: { readonly companyId: string; readonly saleId: string },
    reply: () => Promise<InvoiceConsultation | undefined>,
  ): Promise<InvoiceConsultation | undefined>
  cancel(
    request: CancelInvoiceRequest,
    reply: () => Promise<InvoiceCancellation>,
  ): Promise<InvoiceCancellation>
}

const DIRECT_PASSAGE: ProviderPassage = {
  issue: (_request, reply) => reply(),
  consult: (_request, reply) => reply(),
  cancel: (_request, reply) => reply(),
}

export function criarEmissorFalsoComGuarda(
  store: InvoiceStore,
  passage: ProviderPassage = DIRECT_PASSAGE,
  onIssued?: OnInvoiceIssued,
) {
  const falso = createFakeInvoiceIssuer()
  /* O que a "SEFAZ" ja cancelou, mesmo que a resposta nunca chegue aqui — NR-441. */
  const cancelled = new Map<string, Extract<InvoiceCancellation, { status: 'cancelled' }>>()
  const keyOf = (r: { readonly companyId: string }, saleId: string) => `${r.companyId}:${saleId}`

  return {
    async issue(request: IssueInvoiceRequest): Promise<InvoiceIssueResult> {
      const guardada = await store.findBySale(request.companyId, request.saleId)
      if (guardada !== undefined) return guardada.resultado

      const resultado = await passage.issue(request, async () => {
        const recusa = recusaDaSefaz(request)
        return recusa === undefined
          ? falso.issue(request)
          : { status: 'rejected', rejection: { ...recusa } }
      })

      const gravada = await store.save({
        companyId: request.companyId,
        saleId: request.saleId,
        resultado,
      })
      if (gravada.isNew) onIssued?.(request, gravada.resultado)
      return gravada.resultado
    },

    async consult(request: {
      readonly companyId: string
      readonly saleId: string
    }): Promise<InvoiceConsultation | undefined> {
      /* A memoria do falso e a da "SEFAZ": e ela que sabe da nota cuja resposta se
         perdeu antes de chegar a guarda. */
      return passage.consult(request, async () => {
        const cancellation = cancelled.get(keyOf(request, request.saleId))
        if (cancellation !== undefined) {
          const { protocol, xml } = cancellation
          return { status: 'cancelled', protocol, xml }
        }
        return (
          (await store.findBySale(request.companyId, request.saleId))?.resultado ??
          (await falso.consult(request))
        )
      })
    },

    async cancel(request: CancelInvoiceRequest): Promise<InvoiceCancellation> {
      const validado = cancelInvoiceRequestSchema.safeParse(request)
      if (!validado.success) {
        return {
          status: 'rejected',
          rejection: {
            code: LOCAL_REJECTION_CODES.validation,
            message: validado.error.issues[0]?.message ?? 'Pedido de cancelamento invalido.',
          },
        }
      }

      const guardada = await store.findByAccessKey(request.companyId, request.accessKey)
      if (guardada === undefined) {
        return {
          status: 'rejected',
          rejection: {
            code: LOCAL_REJECTION_CODES.notFound,
            message: 'Nota nao encontrada para esta empresa.',
          },
        }
      }

      const resposta = await passage.cancel(request, async (): Promise<InvoiceCancellation> => {
        const key = keyOf(request, guardada.saleId)
        if (cancelled.has(key)) {
          return {
            status: 'rejected',
            rejection: { code: '573', message: 'Rejeição: Duplicidade de Evento' },
          }
        }
        const done = {
          status: 'cancelled' as const,
          accessKey: request.accessKey,
          protocol: `FAKE${request.accessKey.slice(-12)}`,
          xml: `<evento tpEvento="110111"><chNFe>${request.accessKey}</chNFe></evento>`,
          cancelledAt: request.requestedAt,
        }
        cancelled.set(key, done)
        return done
      })
      if (resposta.status === 'cancelled') {
        const { protocol, xml, cancelledAt } = resposta
        await store.markCancelled(request.companyId, request.accessKey, {
          protocol,
          xml,
          cancelledAt,
        })
      }
      return resposta
    },
  }
}
