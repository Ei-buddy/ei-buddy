import {
  type CancelInvoiceRequest,
  cancelInvoiceRequestSchema,
  type InvoiceCancellation,
  type InvoiceIssueResult,
  type IssueInvoiceRequest,
  LOCAL_REJECTION_CODES,
} from '@na-regua/contracts'
import { createFakeInvoiceIssuer, type FakeInvoiceIssuerOptions } from './fake-issuer.js'
import type { InvoiceStore } from './invoice-store.js'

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

export function criarEmissorFalsoComGuarda(store: InvoiceStore) {
  const falso = createFakeInvoiceIssuer()

  return {
    async issue(request: IssueInvoiceRequest): Promise<InvoiceIssueResult> {
      const guardada = await store.findBySale(request.companyId, request.saleId)
      if (guardada !== undefined) return guardada.resultado

      const recusa = recusaDaSefaz(request)
      const resultado: InvoiceIssueResult =
        recusa === undefined
          ? await falso.issue(request)
          : { status: 'rejected', rejection: { ...recusa } }

      const gravada = await store.save({
        companyId: request.companyId,
        saleId: request.saleId,
        resultado,
      })
      return gravada.resultado
    },

    async consult(request: {
      readonly companyId: string
      readonly saleId: string
    }): Promise<InvoiceIssueResult | undefined> {
      return (await store.findBySale(request.companyId, request.saleId))?.resultado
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

      const evento = {
        protocol: `FAKE${request.accessKey.slice(-12)}`,
        xml: `<evento tpEvento="110111"><chNFe>${request.accessKey}</chNFe></evento>`,
        cancelledAt: request.requestedAt,
      }
      await store.markCancelled(request.companyId, request.accessKey, evento)
      return { status: 'cancelled', accessKey: request.accessKey, ...evento }
    },
  }
}
