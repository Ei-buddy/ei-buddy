import { describe, expect, it } from 'vitest'
import { InMemoryUsage } from '../usage/fakes.js'
import { isAppError } from '../app-error.js'
import type { ExecutionContext } from '../context.js'
import type { OpenedInvoiceRequest } from '../ports/invoice-request.js'
import type { ItemFiscalDaVenda, SituacaoDaNfce, VendaParaNota } from '../ports/sale-fiscal.js'
import { requestInvoice } from './request-invoice.js'

/**
 * O gatilho da emissao — NR-042, RF-045, RF-046.
 *
 * O que se guarda aqui e a PRE-CHECAGEM: recusar antes de transmitir, e recusar
 * dizendo qual produto falta. Sem isso, o custo cai na SEFAZ e volta um codigo
 * numerico que ninguem le.
 */

const AGORA = new Date('2026-09-04T12:00:00.000Z')
const EMPRESA = 'empresa-1'

function contexto(over: Partial<ExecutionContext> = {}): ExecutionContext {
  return {
    companyId: EMPRESA,
    userId: 'usuario-1',
    role: 'owner',
    channel: 'app',
    requestId: 'req-1',
    now: AGORA,
    ...over,
  }
}

const item = (over: Partial<ItemFiscalDaVenda> = {}): ItemFiscalDaVenda => ({
  productId: 'prod-1',
  description: 'Cafe torrado 500g',
  quantity: 1,
  returnedQuantity: 0,
  unitPriceCents: 1990,
  unitOfMeasure: 'un',
  ncm: '09011110',
  cfop: '5102',
  taxSituationCode: '102',
  ...over,
})

const OPENED: OpenedInvoiceRequest = {
  status: 'opened',
  requestedAt: AGORA.toISOString(),
  requestedBy: 'usuario-1',
}

function cenario(
  venda: VendaParaNota | undefined,
  situacao?: SituacaoDaNfce,
  /** O que o banco responde ao abrir o pedido, com a venda travada. */
  opened: OpenedInvoiceRequest = OPENED,
) {
  const usage = new InMemoryUsage()
  const enfileirados: unknown[] = []
  /** Em ordem: o pedido entra no banco ANTES da fila, ou o estorno nao o ve. */
  const passos: string[] = []
  return {
    usage,
    enfileirados,
    passos,
    deps: {
      sales: { forInvoice: async () => venda },
      queue: {
        enqueue: async (r: unknown) => {
          enfileirados.push(r)
          passos.push('enfileirou')
          return true
        },
      },
      store: {
        situationOf: async () => situacao,
        open: async () => {
          passos.push('gravou o pedido')
          return opened
        },
      },
      usage,
    },
  }
}

const vendaValida: VendaParaNota = {
  saleId: 'venda-1',
  returnedAmountCents: 0,
  items: [item()],
  payments: [{ method: 'cash', amountCents: 1990 }],
  recipient: undefined,
}

async function pegaErro(fn: () => Promise<unknown>) {
  try {
    await fn()
    return undefined
  } catch (e) {
    return e
  }
}

describe('o que o pedido conta como uso — NR-413', () => {
  const RECUSADA: SituacaoDaNfce = {
    status: 'rejected',
    rejection: { code: '462', message: 'CSC invalido.' },
  }
  const pedir = async (c: ReturnType<typeof cenario>) => {
    await pegaErro(() => requestInvoice(c.deps, contexto(), { saleId: 'venda-1' }))
    return c.usage.names()
  }

  it('o primeiro pedido e nota pedida, e leva quem pediu para o worker', async () => {
    const c = cenario(vendaValida)
    expect(await pedir(c)).toEqual(['invoice_requested'])
    expect(c.enfileirados[0]).toMatchObject({ requestedBy: 'usuario-1' })
  })

  it('depois de uma recusa e nota corrigida, e nao um segundo pedido', async () => {
    expect(await pedir(cenario(vendaValida, RECUSADA))).toEqual(['invoice_corrected'])
  })

  it('clique duplo com o pedido ainda na fila nao conta', async () => {
    expect(
      await pedir(cenario(vendaValida, undefined, { ...OPENED, status: 'already-open' })),
    ).toEqual([])
  })

  it('venda que nao existe nao conta', async () => {
    expect(await pedir(cenario(undefined))).toEqual([])
  })
})

/*
 * A nota recusada nao podia ser pedida de novo — NR-265. Um CSC errado no
 * primeiro teste deixava a venda sem nota para sempre.
 */
describe('pedir de novo', () => {
  const recusada = (code: string, message = 'CSC invalido.'): SituacaoDaNfce => ({
    status: 'rejected',
    rejection: { code, message },
  })

  it('recusada: grava o pedido novo e enfileira, nessa ordem', async () => {
    const c = cenario(vendaValida, recusada('462'))
    const r = await requestInvoice(c.deps, contexto(), { saleId: 'venda-1' })
    expect(r.status).toBe('queued')
    expect(c.passos).toEqual(['gravou o pedido', 'enfileirou'])
  })

  it('recusada e ainda sem classificacao: a recusa antiga fica, e nada e enfileirado', async () => {
    const c = cenario({ ...vendaValida, items: [item({ ncm: null })] }, recusada('462'))
    const erro = await pegaErro(() => requestInvoice(c.deps, contexto(), { saleId: 'venda-1' }))
    expect(isAppError(erro) && erro.code).toBe('VALIDATION_FAILED')
    expect(c.passos).toEqual([])
  })

  it.each(['301', '302', 'SEFAZ-DENEGADA', 'LOCAL-CANCELADA-NO-EMISSOR'])(
    'denegada, ou cancelada no emissor (%s) nao pode: reenviar nao resolve, e a mensagem dela e a que fica',
    async (code) => {
      const c = cenario(vendaValida, recusada(code, 'Regularize a situacao fiscal.'))
      const erro = await pegaErro(() => requestInvoice(c.deps, contexto(), { saleId: 'venda-1' }))
      expect(isAppError(erro) && erro.message).toBe('Regularize a situacao fiscal.')
      expect(c.passos).toEqual([])
    },
  )

  it.each(['authorized', 'contingency'] as const)(
    'ja %s: responde que esta tudo certo, sem mandar outra',
    async (status) => {
      const c = cenario(vendaValida, { status })
      const r = await requestInvoice(c.deps, contexto(), { saleId: 'venda-1' })
      expect(r).toEqual({ status: 'queued', saleId: 'venda-1' })
      expect(c.passos).toEqual([])
    },
  )

  it('ja processando: volta para a fila o MESMO pedido, e nao um segundo', async () => {
    const first = '2026-09-04T11:00:00.000Z'
    const c = cenario(
      vendaValida,
      { status: 'processing', requestedAt: first, isWithdrawn: false },
      { status: 'already-open', requestedAt: first, requestedBy: 'usuario-2' },
    )
    await requestInvoice(c.deps, contexto(), { saleId: 'venda-1' })
    expect(c.enfileirados).toMatchObject([{ requestedAt: first, requestedBy: 'usuario-2' }])
  })

  it('o estorno chegou antes: recusa e nao enfileira — TRI-038', async () => {
    const c = cenario(vendaValida, undefined, { status: 'sale-reversed' })
    const erro = await pegaErro(() => requestInvoice(c.deps, contexto(), { saleId: 'venda-1' }))
    expect(isAppError(erro) && erro.message).toMatch(/estornada ou devolvida/)
    expect(c.enfileirados).toEqual([])
    expect(await c.usage.names()).toEqual([])
  })

  it('cancelada: diz que a venda nao tem segunda nota', async () => {
    const c = cenario(vendaValida, { status: 'cancelled' })
    const erro = await pegaErro(() => requestInvoice(c.deps, contexto(), { saleId: 'venda-1' }))
    expect(isAppError(erro) && erro.message).toMatch(/foi cancelada/)
    expect(c.passos).toEqual([])
  })

  it('loja sem emissao liberada le o motivo na hora, e nada vai para a fila', async () => {
    const c = cenario(vendaValida)
    const readiness = { blockedBecause: async () => 'Falta o certificado digital.' }
    const erro = await pegaErro(() =>
      requestInvoice({ ...c.deps, readiness }, contexto(), { saleId: 'venda-1' }),
    )
    expect(isAppError(erro) && erro.message).toBe('Falta o certificado digital.')
    expect(c.passos).toEqual([])
  })
})

describe('pedir a nota', () => {
  it('enfileira e responde "na fila", nao "emitida"', async () => {
    const c = cenario(vendaValida)

    const r = await requestInvoice(c.deps, contexto(), { saleId: 'venda-1' })

    /* Dizer "emitida" seria mentir: a SEFAZ ainda nao viu a nota. */
    expect(r.status).toBe('queued')
    expect(c.enfileirados).toHaveLength(1)
  })

  it('monta o pedido com os campos fiscais do produto', async () => {
    const c = cenario(vendaValida)

    await requestInvoice(c.deps, contexto(), { saleId: 'venda-1' })

    expect(c.enfileirados[0]).toMatchObject({
      companyId: EMPRESA,
      saleId: 'venda-1',
      items: [{ ncm: '09011110', cfop: '5102', taxSituationCode: '102' }],
    })
  })

  it('venda de outra empresa responde como inexistente', async () => {
    const c = cenario(undefined)

    const erro = await pegaErro(() => requestInvoice(c.deps, contexto(), { saleId: 'venda-9' }))

    /* 404 e nao 403: confirmar que a venda existe ja e informacao. */
    expect(isAppError(erro) && erro.code).toBe('NOT_FOUND')
  })
})

describe('a pre-checagem — RF-046', () => {
  it('recusa produto sem NCM, e NOMEIA o produto', async () => {
    const c = cenario({
      ...vendaValida,
      items: [item({ description: 'Refrigerante 2L', ncm: null })],
    })

    const erro = await pegaErro(() => requestInvoice(c.deps, contexto(), { saleId: 'venda-1' }))

    /*
     * "Dados fiscais incompletos" manda o lojista abrir um produto por um. O
     * nome manda ele direto ao que falta.
     */
    expect((erro as Error).message).toContain('Refrigerante 2L')
    expect((erro as Error).message).toMatch(/NCM/)
  })

  it('recusa tambem por CFOP e por CST ausentes', async () => {
    for (const faltando of [{ cfop: null }, { taxSituationCode: null }] as const) {
      const c = cenario({ ...vendaValida, items: [item(faltando)] })
      const erro = await pegaErro(() => requestInvoice(c.deps, contexto(), { saleId: 'venda-1' }))
      expect(isAppError(erro) && erro.code).toBe('VALIDATION_FAILED')
    }
  })

  it('NADA e enfileirado quando falta classificacao', async () => {
    const c = cenario({ ...vendaValida, items: [item({ ncm: null })] })

    await pegaErro(() => requestInvoice(c.deps, contexto(), { saleId: 'venda-1' }))

    /* Recusar aqui custa nada; recusar na SEFAZ gasta transmissao e entra no
       historico do emitente. */
    expect(c.enfileirados).toHaveLength(0)
  })

  it('corta a lista em tres nomes e diz quantos faltam', async () => {
    const c = cenario({
      ...vendaValida,
      items: ['A', 'B', 'C', 'D', 'E'].map((n) => item({ description: n, ncm: null })),
    })

    const erro = await pegaErro(() => requestInvoice(c.deps, contexto(), { saleId: 'venda-1' }))

    /* Uma venda de trinta itens sem classificacao viraria um paragrafo que
       ninguem le, e o primeiro produto ja basta para entender o que fazer. */
    expect((erro as Error).message).toContain('e mais 2')
    expect((erro as Error).message).not.toContain('D')
  })

  it('venda sem item nao vira nota', async () => {
    const c = cenario({ ...vendaValida, items: [] })

    const erro = await pegaErro(() => requestInvoice(c.deps, contexto(), { saleId: 'venda-1' }))

    expect(isAppError(erro) && erro.code).toBe('VALIDATION_FAILED')
  })
})

describe('quem pode', () => {
  it('o contador nao emite nota', async () => {
    const c = cenario(vendaValida)

    const erro = await pegaErro(() =>
      requestInvoice(c.deps, contexto({ role: 'accountant' }), { saleId: 'venda-1' }),
    )

    expect(isAppError(erro) && erro.code).toBe('FORBIDDEN')
  })
})

describe('servico fica fora da NFC-e — NR-241', () => {
  const corte = item({
    productId: 'prod-corte',
    description: 'Corte de cabelo',
    unitPriceCents: 6000,
    ncm: null,
    cfop: null,
    taxSituationCode: null,
    nbsCode: '101011000',
  })

  it('leva so a mercadoria, e servico sem NCM nao trava a nota', async () => {
    const c = cenario({
      ...vendaValida,
      items: [item({ unitPriceCents: 4000 }), corte],
      payments: [{ method: 'pix', amountCents: 10000 }],
    })

    await requestInvoice(c.deps, contexto(), { saleId: 'venda-1' })

    const pedido = c.enfileirados[0] as { items: { description: string }[]; payments: unknown[] }
    expect(pedido.items.map((i) => i.description)).toEqual(['Cafe torrado 500g'])
    /* So a parte da mercadoria: 40% de R$ 100,00. */
    expect(pedido.payments).toEqual([{ method: 'pix', amountCents: 4000 }])
  })

  it('venda so de servico manda emitir a NFS-e', async () => {
    const c = cenario({ ...vendaValida, items: [corte] })
    const erro = await pegaErro(() => requestInvoice(c.deps, contexto(), { saleId: 'venda-1' }))
    expect(isAppError(erro) && erro.message).toMatch(/emita a NFS-e/)
    expect(c.enfileirados).toHaveLength(0)
  })
})

describe('pagamentos da parte da venda — NR-241, NR-243', () => {
  it('ajusta ao total da nota na proporcao, e a soma fecha no centavo', async () => {
    const { pagamentosDaParte } = await import('./request-invoice.js')
    const r = pagamentosDaParte(
      [
        { method: 'cash', amountCents: 3333 },
        { method: 'pix', amountCents: 3334 },
      ],
      2222,
    )
    expect(r.reduce((s, p) => s + p.amountCents, 0)).toBe(2222)
    expect(r.map((p) => p.method)).toEqual(['cash', 'pix'])
  })

  it('pagamentos que ja somam o total voltam intactos', async () => {
    const { pagamentosDaParte } = await import('./request-invoice.js')
    const pagamentos = [{ method: 'cash', amountCents: 1990 }]
    expect(pagamentosDaParte(pagamentos, 1990)).toEqual(pagamentos)
  })
})

describe('desconto da venda na NFC-e — NR-243', () => {
  it('rateia o desconto entre os itens e os pagamentos fecham no total da nota', async () => {
    const c = cenario({
      ...vendaValida,
      discountCents: 1000,
      items: [
        item({ productId: 'a', unitPriceCents: 3000 }),
        item({ productId: 'b', unitPriceCents: 1000, quantity: 2 }),
      ],
      payments: [{ method: 'pix', amountCents: 4000 }],
    })

    await requestInvoice(c.deps, contexto(), { saleId: 'venda-1' })

    const pedido = c.enfileirados[0] as {
      items: { productId: string; discountCents?: number }[]
      payments: { amountCents: number }[]
    }
    /* R$ 10 de desconto em R$ 50: R$ 6 no item de R$ 30, R$ 4 no de R$ 20. */
    expect(pedido.items.map((i) => i.discountCents)).toEqual([600, 400])
    /* Total da nota: 50 - 10 = 40, o que foi pago. */
    expect(pedido.payments.reduce((s, p) => s + p.amountCents, 0)).toBe(4000)
  })

  it('o centavo que sobra do rateio vai para o item de maior valor', async () => {
    const { comDesconto } = await import('./request-invoice.js')
    const itens = [
      {
        ...item({ productId: 'a', unitPriceCents: 100 }),
        ncm: '09011110',
        cfop: '5102',
        taxSituationCode: '102',
      },
      {
        ...item({ productId: 'b', unitPriceCents: 100 }),
        ncm: '09011110',
        cfop: '5102',
        taxSituationCode: '102',
      },
      {
        ...item({ productId: 'c', unitPriceCents: 101 }),
        ncm: '09011110',
        cfop: '5102',
        taxSituationCode: '102',
      },
    ] as Parameters<typeof comDesconto>[0]
    const r = comDesconto(itens, 10)
    expect(r.map((i) => i.discountCents ?? 0)).toEqual([3, 3, 4])
  })

  it('venda mista: a NFC-e leva so o desconto que nao e dos servicos', async () => {
    const c = cenario({
      ...vendaValida,
      discountCents: 1000,
      items: [
        item({ unitPriceCents: 4000 }),
        item({
          productId: 'prod-corte',
          description: 'Corte',
          unitPriceCents: 6000,
          ncm: null,
          cfop: null,
          taxSituationCode: null,
          nbsCode: '101011000',
        }),
      ],
      payments: [{ method: 'pix', amountCents: 9000 }],
    })

    await requestInvoice(c.deps, contexto(), { saleId: 'venda-1' })

    const pedido = c.enfileirados[0] as {
      items: { discountCents?: number }[]
      payments: { amountCents: number }[]
    }
    /* Dos R$ 10, R$ 6 sao do servico (60% do bruto) e R$ 4 da mercadoria. */
    expect(pedido.items.map((i) => i.discountCents)).toEqual([400])
    expect(pedido.payments).toEqual([{ method: 'pix', amountCents: 3600 }])
  })

  it('sem desconto, nada muda no item', async () => {
    const c = cenario(vendaValida)
    await requestInvoice(c.deps, contexto(), { saleId: 'venda-1' })
    const pedido = c.enfileirados[0] as { items: Record<string, unknown>[] }
    expect(pedido.items[0]).not.toHaveProperty('discountCents')
  })
})

describe('venda devolvida em parte — TRI-094', () => {
  const request = async (venda: Partial<VendaParaNota>) => {
    const c = cenario({ ...vendaValida, ...venda })
    const error = await pegaErro(() => requestInvoice(c.deps, contexto(), { saleId: 'venda-1' }))
    return { error, sent: c.enfileirados[0] }
  }

  it('tudo devolvido: recusa como venda devolvida, e nao como venda sem item', async () => {
    const { error } = await request({
      items: [item({ returnedQuantity: 1 })],
      returnedAmountCents: 1990,
    })
    expect(isAppError(error) && error.code).toBe('CONFLICT')
    expect((error as Error).message).toMatch(/estornada ou devolvida/)
  })

  it('produto devolvido inteiro e sem NCM nao trava a nota do que ficou', async () => {
    const { sent } = await request({
      items: [item(), item({ description: 'Sem NCM', ncm: null, returnedQuantity: 1 })],
      returnedAmountCents: 1990,
      payments: [{ method: 'cash', amountCents: 3980 }],
    })
    expect(sent).toMatchObject({
      items: [{ description: 'Cafe torrado 500g', quantity: 1 }],
      payments: [{ method: 'cash', amountCents: 1990 }],
    })
  })

  /* O item tinha R$ 5,00 de desconto proprio, que o total da venda nao abateu. */
  it('valor devolvido que nao fecha com os itens: recusa, em vez de inventar um preco', async () => {
    const { error } = await request({
      items: [item({ quantity: 2, returnedQuantity: 1 })],
      returnedAmountCents: 1740,
      payments: [{ method: 'cash', amountCents: 3980 }],
    })
    expect(isAppError(error) && error.code).toBe('CONFLICT')
    expect((error as Error).message).toMatch(/não fecha/)
  })
})
