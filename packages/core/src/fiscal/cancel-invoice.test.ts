import {
  type CancelledAtProvider,
  ErroDeIntegracao,
  type InvoiceConsultation,
  type InvoiceIssueResult,
  LOCAL_REJECTION_CODES,
} from '@na-regua/contracts'
import { describe, expect, it } from 'vitest'
import type { ExecutionContext } from '../context.js'
import type { SituacaoDaNfce } from '../ports/sale-fiscal.js'
import { cancelSaleInvoice } from './cancel-invoice.js'

const AGORA = new Date('2026-10-05T12:00:00.000Z')
const ctx: ExecutionContext = {
  companyId: 'emp-1',
  userId: 'user-1',
  role: 'owner',
  channel: 'app',
  requestId: 'req-1',
  now: AGORA,
}
const CHAVE = '4'.repeat(44)

const autorizada = (minutosAtras: number): InvoiceIssueResult => ({
  status: 'authorized',
  accessKey: CHAVE,
  number: 1,
  series: 1,
  xml: '<nfe/>',
  issuedAt: new Date(AGORA.getTime() - minutosAtras * 60_000).toISOString(),
  danfeUrl: 'https://danfe',
})

function cenario(
  nota: InvoiceIssueResult | undefined,
  sefazRecusa = false,
  situation?: SituacaoDaNfce,
) {
  const feito = { cancelados: [] as string[], trilha: 0 }
  const marked: unknown[] = []
  const deps = {
    store: {
      findBySale: async () => (nota === undefined ? undefined : { resultado: nota }),
      situationOf: async () => situation,
      markCancelled: async (...args: unknown[]) => void marked.push(args),
    },
    invoices: {
      consult: async (): Promise<InvoiceConsultation | undefined> => nota,
      cancel: async (r: { accessKey: string }) => {
        if (sefazRecusa) {
          return {
            status: 'rejected' as const,
            rejection: { code: '501', message: 'Prazo expirado' },
          }
        }
        feito.cancelados.push(r.accessKey)
        return {
          status: 'cancelled' as const,
          accessKey: r.accessKey,
          protocol: 'P-1',
          xml: '<ev/>',
          cancelledAt: AGORA.toISOString(),
        }
      },
    },
    audit: { record: async () => void (feito.trilha += 1) as never },
  }
  return { deps, feito, marked }
}

const pedido = { saleId: 'v-1', reason: 'Cliente desistiu da compra no caixa' }

describe('cancelar a nota da venda — RF-050, RF-051', () => {
  it('emissor fora do ar vira uma frase, e nao um erro interno — NR-265', async () => {
    const c = cenario(autorizada(10))
    const invoices = {
      consult: async () => autorizada(10),
      cancel: async () => {
        throw new ErroDeIntegracao('Focus NFe respondeu 503', {
          provedor: 'focusnfe',
          operacao: 'DELETE',
        })
      },
    }
    await expect(cancelSaleInvoice({ ...c.deps, invoices }, ctx, pedido)).rejects.toMatchObject({
      code: 'CONFLICT',
      message: expect.stringMatching(/não respondeu agora/),
    })
    expect(c.feito.trilha).toBe(0)
  })

  it('cancela dentro do prazo e registra na trilha', async () => {
    const c = cenario(autorizada(10))
    const r = await cancelSaleInvoice(c.deps, ctx, pedido)

    expect(r.protocol).toBe('P-1')
    expect(c.feito).toEqual({ cancelados: [CHAVE], trilha: 1 })
  })

  it('fora do prazo recusa sem transmitir', async () => {
    const c = cenario(autorizada(31))
    await expect(cancelSaleInvoice(c.deps, ctx, pedido)).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(c.feito.cancelados).toEqual([])
  })

  it('sem nota, ou nota em contingencia, nao cancela', async () => {
    await expect(cancelSaleInvoice(cenario(undefined).deps, ctx, pedido)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
    const contingencia = { ...autorizada(5), status: 'contingency', reason: 'offline' } as never
    await expect(cancelSaleInvoice(cenario(contingencia).deps, ctx, pedido)).rejects.toMatchObject({
      code: 'CONFLICT',
    })
  })

  it('nota ainda processando diz para esperar, e nao que ela nao existe — TRI-038', async () => {
    const pending = cenario(undefined, false, {
      status: 'processing',
      requestedAt: AGORA.toISOString(),
      isWithdrawn: false,
    })
    await expect(cancelSaleInvoice(pending.deps, ctx, pedido)).rejects.toMatchObject({
      code: 'CONFLICT',
      message: expect.stringMatching(/em processamento/),
    })
  })

  it('a recusa da SEFAZ volta com a frase dela', async () => {
    const c = cenario(autorizada(5), true)
    await expect(cancelSaleInvoice(c.deps, ctx, pedido)).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      message: 'Prazo expirado',
    })
  })
})

describe('a SEFAZ cancelou e a resposta se perdeu — NR-441, TRI-095', () => {
  const offline = () =>
    new ErroDeIntegracao('fetch failed', { provedor: 'focusnfe', operacao: 'DELETE' })
  const CANCELLED: CancelledAtProvider = {
    status: 'cancelled',
    protocol: 'P-9',
    xml: '/arquivos/cancelamento.xml',
  }
  const lost = async (): Promise<never> => {
    throw offline()
  }
  const refused = async () => ({
    status: 'rejected' as const,
    rejection: { code: '573', message: 'Rejeição: Duplicidade de Evento' },
  })
  const withProvider = (
    minutesAgo: number,
    cancel: () => Promise<never> | ReturnType<typeof refused>,
    consult: () => Promise<InvoiceConsultation | undefined>,
  ) => {
    const c = cenario(autorizada(minutesAgo))
    return {
      ...c,
      run: () => cancelSaleInvoice({ ...c.deps, invoices: { cancel, consult } }, ctx, pedido),
    }
  }

  it.each([
    ['sem resposta', 10, lost],
    ['com a recusa de quem já está cancelada', 10, refused],
    ['com o prazo vencido entre uma tentativa e outra', 31, lost],
  ])('%s: a nota fica cancelada, com protocolo, XML e trilha', async (_case, minutes, cancel) => {
    const c = withProvider(minutes, cancel, async () => CANCELLED)

    expect(await c.run()).toEqual({ protocol: 'P-9', cancelledAt: AGORA.toISOString() })
    expect(c.marked).toEqual([
      [
        'emp-1',
        CHAVE,
        { protocol: 'P-9', xml: '/arquivos/cancelamento.xml', cancelledAt: AGORA.toISOString() },
      ],
    ])
    expect(c.feito.trilha).toBe(1)
  })

  it('cancelada lá, mas ainda sem protocolo: pede para tentar de novo, e nada muda aqui', async () => {
    const c = withProvider(10, lost, async () => ({ status: 'cancelled' }))
    await expect(c.run()).rejects.toMatchObject({
      code: 'CONFLICT',
      message: expect.stringMatching(/já foi cancelada.*protocolo/su),
    })
    expect([c.marked, c.feito.trilha]).toEqual([[], 0])
  })

  it.each([
    ['a nota continua valendo', async () => autorizada(10)],
    ['a consulta também não responde', lost],
  ])('%s: vale o que o cancelamento respondeu', async (_case, consult) => {
    await expect(withProvider(10, lost, consult).run()).rejects.toMatchObject({
      message: expect.stringMatching(/não respondeu agora/),
    })
    await expect(withProvider(10, refused, consult).run()).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      message: 'Rejeição: Duplicidade de Evento',
    })
    const late = withProvider(31, lost, consult)
    await expect(late.run()).rejects.toMatchObject({
      message: expect.stringMatching(/Passou o prazo/),
    })
    expect([late.marked, late.feito.trilha]).toEqual([[], 0])
  })

  it('justificativa inválida não saiu daqui: recusa sem consultar', async () => {
    let asked = 0
    const c = withProvider(
      10,
      async () => ({
        status: 'rejected' as const,
        rejection: { code: LOCAL_REJECTION_CODES.validation, message: 'Justificativa curta.' },
      }),
      async () => {
        asked += 1
        return CANCELLED
      },
    )
    await expect(c.run()).rejects.toMatchObject({ message: 'Justificativa curta.' })
    expect(asked).toBe(0)
  })

  it('defeito nosso não vira "o emissor não respondeu"', async () => {
    const bug = async (): Promise<never> => {
      throw new TypeError('bug')
    }
    await expect(withProvider(10, bug, async () => CANCELLED).run()).rejects.toThrow('bug')
    await expect(withProvider(10, lost, bug).run()).rejects.toThrow('bug')
  })
})
