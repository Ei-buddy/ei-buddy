import { describe, expect, it } from 'vitest'
import { criarProvedorDeAssinaturaAsaas } from './asaas-subscription-provider.js'
import {
  pedidoDeAssinatura,
  verificarContratoDeAssinatura,
} from './subscription-provider-contract.js'

/**
 * O adapter de assinatura contra um Asaas falso — NR-063.
 *
 * O falso vive AQUI e nao em `src`: ele nao e produto, e um duble de teste. O
 * que ele imita e a FORMA da API — caminhos, campos, decimal no valor, e o
 * token estatico no cabecalho do webhook —, nao a regra de negocio dela.
 *
 * Uma chave so, e de proposito: a mensalidade e cobrada na CONTA-PAI. Se este
 * duble guardasse por chave, como o de `payments`, estaria imitando a conta
 * errada.
 */

const TOKEN = 'token-de-aviso-da-conta-pai'

function asaasFalso() {
  const assinaturas = new Map<string, Record<string, unknown>>()
  const clientes = new Map<string, Record<string, unknown>>()
  const pagamentos = new Map<string, Record<string, unknown>>()
  let sequencia = 0

  const json = (corpo: unknown, status = 200) =>
    new Response(JSON.stringify(corpo), { status, headers: { 'content-type': 'application/json' } })

  const fetchFalso: typeof globalThis.fetch = async (entrada, init) => {
    const url = new URL(String(entrada))
    const caminho = url.pathname.replace('/v3', '')
    const metodo = init?.method ?? 'GET'
    const corpo =
      init?.body === undefined ? {} : (JSON.parse(String(init.body)) as Record<string, unknown>)

    if (caminho === '/subscriptions' && metodo === 'POST') {
      sequencia += 1
      const id = `sub_${sequencia}`
      const criada = {
        id,
        status: 'ACTIVE',
        value: corpo.value,
        cycle: corpo.cycle,
        billingType: corpo.billingType,
        nextDueDate: corpo.nextDueDate,
        externalReference: corpo.externalReference,
      }
      assinaturas.set(id, criada)
      /* Como o Asaas: a recorrencia ja nasce com a primeira cobranca. */
      const pagamento = {
        id: `pay_${sequencia}`,
        subscription: id,
        status: 'PENDING',
        value: corpo.value,
        dueDate: corpo.nextDueDate,
        externalReference: corpo.externalReference,
      }
      pagamentos.set(pagamento.id, pagamento)
      return json(criada)
    }

    if (caminho === '/customers' && metodo === 'GET') {
      const ref = url.searchParams.get('externalReference')
      return json({ data: [...clientes.values()].filter((c) => c.externalReference === ref) })
    }

    if (caminho === '/customers' && metodo === 'POST') {
      if (typeof corpo.cpfCnpj !== 'string') return json({ errors: [{ code: 'invalid' }] }, 400)
      const cliente = { id: `cus_${clientes.size + 1}`, deleted: false, ...corpo }
      clientes.set(String(cliente.id), cliente)
      return json(cliente)
    }

    const daAssinatura = /^\/subscriptions\/([^/]+)\/payments$/.exec(caminho)
    if (daAssinatura && metodo === 'GET') {
      return json({
        data: [...pagamentos.values()].filter((p) => p.subscription === daAssinatura[1]),
      })
    }

    const qr = /^\/payments\/([^/]+)\/pixQrCode$/.exec(caminho)
    if (qr && metodo === 'GET') {
      if (!pagamentos.has(qr[1]!)) return json({ errors: [{ code: 'not_found' }] }, 404)
      return json({
        encodedImage: 'iVBORw0KGgo=',
        payload: `000201PIX${qr[1]}`,
        expirationDate: null,
      })
    }

    const umPagamento = /^\/payments\/([^/]+)$/.exec(caminho)
    if (umPagamento && metodo === 'GET') {
      const pagamento = pagamentos.get(umPagamento[1]!)
      if (pagamento === undefined) return json({ errors: [{ code: 'not_found' }] }, 404)
      return json(pagamento)
    }
    if (umPagamento && metodo === 'POST') {
      const pagamento = pagamentos.get(umPagamento[1]!)
      if (pagamento === undefined) return json({ errors: [{ code: 'not_found' }] }, 404)
      pagamento.value = corpo.value
      return json(pagamento)
    }

    if (caminho === '/subscriptions' && metodo === 'GET') {
      const ref = url.searchParams.get('externalReference')
      return json({ data: [...assinaturas.values()].filter((a) => a.externalReference === ref) })
    }

    const uma = /^\/subscriptions\/([^/]+)$/.exec(caminho)
    if (uma && metodo === 'GET') {
      const assinatura = assinaturas.get(uma[1]!)
      return assinatura === undefined
        ? json({ errors: [{ code: 'not_found' }] }, 404)
        : json(assinatura)
    }
    if (uma && metodo === 'POST') {
      const assinatura = assinaturas.get(uma[1]!)
      if (assinatura === undefined) return json({ errors: [{ code: 'not_found' }] }, 404)
      assinatura.value = corpo.value
      if (corpo.updatePendingPayments === true) {
        for (const p of pagamentos.values()) {
          if (p.subscription === uma[1] && p.status === 'PENDING') p.value = corpo.value
        }
      }
      return json(assinatura)
    }
    if (uma && metodo === 'DELETE') {
      const assinatura = assinaturas.get(uma[1]!)
      if (assinatura === undefined) {
        return json({ errors: [{ code: 'not_found', description: 'nao existe' }] }, 404)
      }
      assinatura.status = 'INACTIVE'
      return json({ deleted: true, id: uma[1] })
    }

    return json({ errors: [{ code: 'not_found', description: caminho }] }, 404)
  }

  return { fetchFalso, assinaturas, pagamentos, clientes }
}

function provedor(extra: { fetchFalso?: typeof globalThis.fetch } = {}) {
  const { fetchFalso } = asaasFalso()
  return criarProvedorDeAssinaturaAsaas({
    ambiente: 'sandbox',
    apiKey: 'chave-da-conta-pai',
    webhookAuthToken: TOKEN,
    fetch: extra.fetchFalso ?? fetchFalso,
  })
}

verificarContratoDeAssinatura('asaas', () => provedor())

describe('adapter Asaas de assinatura — o que e proprio dele', () => {
  it('manda a recorrencia mensal, com valor decimal e o primeiro vencimento', async () => {
    const { fetchFalso } = asaasFalso()
    const corpos: Record<string, unknown>[] = []
    const espiao: typeof globalThis.fetch = async (entrada, init) => {
      if (init?.method === 'POST') {
        corpos.push(JSON.parse(String(init.body)) as Record<string, unknown>)
      }
      return fetchFalso(entrada, init)
    }

    await provedor({ fetchFalso: espiao }).createSubscription(
      pedidoDeAssinatura({ amountCents: 8990 }),
    )

    /* 89.9 no corpo, e nao 8990: o Asaas fala decimal. */
    expect(corpos[0]).toMatchObject({
      cycle: 'MONTHLY',
      value: 89.9,
      nextDueDate: '2026-10-05',
    })
  })

  it('deixa o lojista escolher o meio de pagamento', async () => {
    const { fetchFalso } = asaasFalso()
    const corpos: Record<string, unknown>[] = []
    const espiao: typeof globalThis.fetch = async (entrada, init) => {
      if (init?.method === 'POST') {
        corpos.push(JSON.parse(String(init.body)) as Record<string, unknown>)
      }
      return fetchFalso(entrada, init)
    }

    await provedor({ fetchFalso: espiao }).createSubscription(pedidoDeAssinatura())

    /* Fixar um meio aqui decidiria por ele: a DEC-010 fechou "mensalidade",
       nao "mensalidade no cartao". */
    expect(corpos[0]?.billingType).toBe('UNDEFINED')
  })

  it('manda a chave da conta-pai, e nao uma por empresa', async () => {
    const { fetchFalso } = asaasFalso()
    const chaves: string[] = []
    const espiao: typeof globalThis.fetch = async (entrada, init) => {
      chaves.push(String((init?.headers as Record<string, string>).access_token))
      return fetchFalso(entrada, init)
    }

    const p = provedor({ fetchFalso: espiao })
    await p.createSubscription(pedidoDeAssinatura())
    await p.createSubscription(pedidoDeAssinatura({ externalReference: 'assinatura-2' }))

    /* Resolver chave por empresa aqui cobraria a mensalidade na conta do
       proprio lojista. */
    expect(new Set(chaves)).toEqual(new Set(['chave-da-conta-pai']))
  })

  it('assinatura cancelada nao conta como "ja existe"', async () => {
    const { fetchFalso } = asaasFalso()
    const p = criarProvedorDeAssinaturaAsaas({
      ambiente: 'sandbox',
      apiKey: 'chave-da-conta-pai',
      webhookAuthToken: TOKEN,
      fetch: fetchFalso,
    })

    const primeira = await p.createSubscription(pedidoDeAssinatura())
    await p.cancelSubscription({
      companyId: 'empresa-1',
      providerSubscriptionId: primeira.providerSubscriptionId,
      reason: 'Lojista encerrou',
      requestedAt: '2026-09-19T13:00:00.000Z',
    })
    const segunda = await p.createSubscription(pedidoDeAssinatura())

    /* O lojista que encerrou e voltou precisa de uma recorrencia nova, nao da
       carcaca da antiga — que nao gera cobranca nenhuma. */
    expect(segunda.providerSubscriptionId).not.toBe(primeira.providerSubscriptionId)
  })

  it('erro de verdade no cancelamento LANCA, e 404 nao', async () => {
    const { fetchFalso } = asaasFalso()
    const quebrado: typeof globalThis.fetch = async (entrada, init) => {
      if (init?.method === 'DELETE') {
        return new Response('{}', { status: 500, headers: { 'content-type': 'application/json' } })
      }
      return fetchFalso(entrada, init)
    }

    /* 500 e o provedor fora do ar: job para retentar, nao estado final. */
    await expect(
      provedor({ fetchFalso: quebrado }).cancelSubscription({
        companyId: 'empresa-1',
        providerSubscriptionId: 'sub_1',
        reason: 'x',
        requestedAt: '2026-09-19T13:00:00.000Z',
      }),
    ).rejects.toThrow(/cancelamento/i)
  })
})

describe('webhook da conta-pai — RNF-028', () => {
  const pagamentoDaMensalidade = JSON.stringify({
    id: 'evt_1',
    event: 'PAYMENT_CONFIRMED',
    dateCreated: '2026-10-05T12:00:00.000Z',
    payment: {
      id: 'pay_1',
      subscription: 'sub_1',
      value: 89.9,
      externalReference: 'assinatura-1',
    },
  })

  it('aceita com o token que cadastramos, e acha a assinatura pelo pagamento', () => {
    const r = provedor().readWebhook(pagamentoDaMensalidade, TOKEN)

    if (r.status !== 'accepted') throw new Error('esperava aceito')
    expect(r.event.type).toBe('subscription.paid')
    /* O aviso de PAGAMENTO carrega `payment.subscription`; o de ASSINATURA
       carrega `subscription.id`. */
    expect(r.event.providerSubscriptionId).toBe('sub_1')
    expect(r.event.amountCents).toBe(8990)
  })

  it('token errado NAO vira 200', () => {
    /* 200 ensinaria o atacante que o corpo foi aceito — e o corpo diz
       "mensalidade paga", que desbloqueia uma loja. */
    expect(provedor().readWebhook(pagamentoDaMensalidade, 'outro-token').status).toBe(
      'invalid_signature',
    )
  })

  it('sem token configurado recusa tudo', () => {
    const p = criarProvedorDeAssinaturaAsaas({
      ambiente: 'sandbox',
      apiKey: 'chave-da-conta-pai',
      fetch: async () => new Response('{}'),
    })

    /* Configuracao faltando nao pode virar porta aberta. */
    expect(p.readWebhook(pagamentoDaMensalidade, TOKEN).status).toBe('invalid_signature')
  })

  it('token de tamanho diferente recusa sem lancar', () => {
    /* `timingSafeEqual` lanca com buffers diferentes, e um throw viraria 500
       em vez de 401. */
    expect(() => provedor().readWebhook(pagamentoDaMensalidade, 'curto')).not.toThrow()
  })

  it('o cancelamento vem pelo evento de ASSINATURA', () => {
    const corpo = JSON.stringify({
      id: 'evt_2',
      event: 'SUBSCRIPTION_DELETED',
      dateCreated: '2026-11-01T12:00:00.000Z',
      subscription: { id: 'sub_1', value: 89.9, externalReference: 'assinatura-1' },
    })

    const r = provedor().readWebhook(corpo, TOKEN)

    if (r.status !== 'accepted') throw new Error('esperava aceito')
    expect([r.event.type, r.event.providerSubscriptionId]).toEqual([
      'subscription.cancelled',
      'sub_1',
    ])
  })

  it('cobranca GERADA nao e cobranca paga', () => {
    const corpo = JSON.stringify({
      id: 'evt_3',
      event: 'PAYMENT_CREATED',
      payment: { id: 'pay_2', subscription: 'sub_1', value: 89.9 },
    })

    /* Tratar como paga liberaria o acesso de quem so recebeu o boleto. */
    expect(provedor().readWebhook(corpo, TOKEN).status).toBe('ignored')
  })

  it('pagamento avulso da conta-pai e ignorado, e nao malformado', () => {
    const corpo = JSON.stringify({
      id: 'evt_4',
      event: 'PAYMENT_CONFIRMED',
      payment: { id: 'pay_3', value: 50 },
    })

    /* Existe e e legitimo — so nao move assinatura nenhuma. Tratar como erro
       faria o Asaas reentregar para sempre um aviso que nunca vamos querer. */
    expect(provedor().readWebhook(corpo, TOKEN).status).toBe('ignored')
  })

  it('a recusa de pagamento carrega o motivo, para a tela dizer qual foi', () => {
    const corpo = JSON.stringify({
      id: 'evt_5',
      event: 'PAYMENT_OVERDUE',
      failureReason: 'Cartao sem limite.',
      payment: { id: 'pay_4', subscription: 'sub_1', value: 89.9 },
    })

    const r = provedor().readWebhook(corpo, TOKEN)

    if (r.status !== 'accepted') throw new Error('esperava aceito')
    /* RF-113: "pagamento recusado" sem o motivo deixa o lojista tentando o
       mesmo cartao de novo. */
    expect([r.event.type, r.event.failureReason]).toEqual([
      'subscription.payment_failed',
      'Cartao sem limite.',
    ])
  })

  it('corpo que nao e JSON responde malformed, e nao explode', () => {
    expect(provedor().readWebhook('nao sou json', TOKEN).status).toBe('malformed')
  })
})

describe('fatura da mensalidade — NR-063', () => {
  /** Um Asaas com as cobrancas que o teste quiser, para ler a situacao delas. */
  function comCobrancas(cobrancas: Record<string, unknown>[], pixOk = true) {
    const pedidos: { caminho: string; corpo: unknown }[] = []
    const fetchFalso: typeof globalThis.fetch = async (entrada, init) => {
      const caminho = new URL(String(entrada)).pathname.replace('/v3', '')
      pedidos.push({
        caminho,
        corpo: init?.body === undefined ? null : JSON.parse(String(init.body)),
      })
      const json = (c: unknown, status = 200) => new Response(JSON.stringify(c), { status })
      if (/\/payments$/.test(caminho)) return json({ data: cobrancas })
      if (caminho.endsWith('/pixQrCode')) {
        return pixOk
          ? json({ encodedImage: 'PNG', payload: 'BRCODE', expirationDate: '2026-12-31 23:59:59' })
          : json({}, 400)
      }
      const id = /^\/payments\/([^/]+)$/.exec(caminho)?.[1]
      const achada = cobrancas.find((c) => c.id === id)
      return achada === undefined ? json({}, 404) : json(achada)
    }
    return { p: provedor({ fetchFalso }), pedidos }
  }

  it('a fatura a pagar e a vencida mais antiga, antes da pendente do mes seguinte', async () => {
    const { p } = comCobrancas([
      { id: 'pay_nov', status: 'PENDING', value: 89, dueDate: '2026-12-05' },
      { id: 'pay_out', status: 'OVERDUE', value: 89, dueDate: '2026-11-05' },
      { id: 'pay_set', status: 'RECEIVED', value: 89, dueDate: '2026-10-05' },
    ])
    const fatura = await p.openInvoice('sub_1')
    /* E a vencida que segura o acesso: pagar a de dezembro nao destravaria nada. */
    expect(fatura).toMatchObject({ invoiceId: 'pay_out', status: 'overdue', amountCents: 8900 })
    expect(fatura?.pix).toEqual({
      payload: 'BRCODE',
      qrCodePng: 'PNG',
      expiresAt: '2026-12-31 23:59:59',
    })
  })

  it('sem Pix do provedor, a fatura volta sem QR — nunca com um inventado', async () => {
    const { p } = comCobrancas(
      [{ id: 'pay_1', status: 'PENDING', value: 69, dueDate: '2026-12-05' }],
      false,
    )
    expect((await p.openInvoice('sub_1'))?.pix).toBeNull()
  })

  it('as mensalidades pagas saem pelo valor cheio e na data do cliente — NR-279', async () => {
    const { p } = comCobrancas([
      { id: 'pay_dez', status: 'PENDING', value: 89, dueDate: '2026-12-05' },
      { id: 'pay_apagada', status: 'RECEIVED', value: 89, dueDate: '2026-11-20', deleted: true },
      {
        id: 'pay_nov',
        status: 'RECEIVED',
        value: 89,
        netValue: 87.01,
        dueDate: '2026-11-05',
        clientPaymentDate: '2026-11-04',
        paymentDate: '2026-11-05',
      },
      {
        id: 'pay_out',
        status: 'CONFIRMED',
        value: 62.3,
        dueDate: '2026-10-05',
        confirmedDate: '2026-10-03',
      },
      { id: 'pay_set', status: 'REFUNDED', value: 89, dueDate: '2026-09-05' },
    ])
    expect(await p.settledInvoices('sub_1')).toEqual([
      {
        invoiceId: 'pay_nov',
        amountCents: 8900,
        dueDate: '2026-11-05',
        paidOn: '2026-11-04',
        refunded: false,
      },
      {
        invoiceId: 'pay_out',
        amountCents: 6230,
        dueDate: '2026-10-05',
        paidOn: '2026-10-03',
        refunded: false,
      },
      {
        invoiceId: 'pay_set',
        amountCents: 8900,
        dueDate: '2026-09-05',
        paidOn: '2026-09-05',
        refunded: true,
      },
    ])
  })

  it('nada em aberto e nenhuma fatura, e nao erro', async () => {
    const { p } = comCobrancas([
      { id: 'pay_1', status: 'CONFIRMED', value: 89, dueDate: '2026-12-05' },
    ])
    expect(await p.openInvoice('sub_1')).toBeNull()
  })

  it.each([
    ['RECEIVED', 'paid'],
    ['CONFIRMED', 'paid'],
    ['RECEIVED_IN_CASH', 'paid'],
    ['OVERDUE', 'overdue'],
    ['PENDING', 'pending'],
    ['REFUNDED', 'cancelled'],
    ['CHARGEBACK_REQUESTED', 'cancelled'],
    ['AWAITING_RISK_ANALYSIS', 'pending'],
  ])('%s do Asaas e %s para nos', async (status, esperado) => {
    const { p } = comCobrancas([
      { id: 'pay_1', subscription: 'sub_1', status, value: 89, dueDate: '2026-12-05' },
    ])
    expect(await p.invoiceStatus('sub_1', 'pay_1')).toEqual({
      status: esperado,
      dueDate: '2026-12-05',
    })
  })

  it('o cliente vai com o CNPJ da loja, a referencia dela e sem os avisos do Asaas', async () => {
    const pedidos: { caminho: string; corpo: Record<string, unknown> | null }[] = []
    const fetchFalso: typeof globalThis.fetch = async (entrada, init) => {
      const caminho = new URL(String(entrada)).pathname.replace('/v3', '')
      const corpo =
        init?.body === undefined ? null : (JSON.parse(String(init.body)) as Record<string, unknown>)
      pedidos.push({ caminho, corpo })
      return new Response(JSON.stringify(init?.method === 'POST' ? { id: 'cus_9' } : { data: [] }))
    }
    const id = await provedor({ fetchFalso }).ensureCustomer({
      companyId: 'empresa-7',
      name: 'Loja Sete',
      cpfCnpj: '11222333000181',
      email: null,
      mobilePhone: '41988887777',
    })
    expect(id).toBe('cus_9')
    expect(pedidos.at(-1)?.corpo).toEqual({
      name: 'Loja Sete',
      cpfCnpj: '11222333000181',
      mobilePhone: '41988887777',
      externalReference: 'empresa-7',
      /* Os lembretes saem do EiBuddy: dois avisos da mesma fatura confundem. */
      notificationDisabled: true,
    })
  })

  it('o aviso traz o vencimento da fatura', () => {
    const corpo = JSON.stringify({
      id: 'evt_9',
      event: 'PAYMENT_OVERDUE',
      payment: {
        id: 'pay_9',
        subscription: 'sub_1',
        value: 89,
        dueDate: '2026-11-05',
        externalReference: 'empresa-1',
      },
    })
    const r = provedor().readWebhook(corpo, TOKEN)
    if (r.status !== 'accepted') throw new Error('esperava aceito')
    expect(r.event.dueDate).toBe('2026-11-05')
  })
})

/*
 * "Nao consegui perguntar" nunca e "nao existe" — NR-261.
 *
 * O adapter lia o corpo sem olhar o codigo da resposta: um 500 na busca virava
 * lista vazia, e lista vazia tem consequencia — criar OUTRA mensalidade para a
 * mesma loja, ou dizer a quem deve que nao ha nada a pagar.
 */
describe('Asaas com problema — NR-261', () => {
  /** O Asaas falso, com uma resposta trocada para o caminho que casar. */
  function comFalha(
    quando: (metodo: string, caminho: string) => boolean,
    resposta: () => Response | Promise<Response> = () => new Response('{}', { status: 500 }),
  ) {
    const { fetchFalso, assinaturas } = asaasFalso()
    const pausas: number[] = []
    const p = criarProvedorDeAssinaturaAsaas({
      ambiente: 'sandbox',
      apiKey: 'chave-da-conta-pai',
      webhookAuthToken: TOKEN,
      esperar: async (ms) => void pausas.push(ms),
      fetch: async (entrada, init) => {
        const caminho = new URL(String(entrada)).pathname.replace('/v3', '')
        return quando(init?.method ?? 'GET', caminho) ? resposta() : fetchFalso(entrada, init)
      },
    })
    return { p, assinaturas, pausas }
  }

  it('busca que falha nao cria uma segunda mensalidade', async () => {
    const { p, assinaturas } = comFalha((m, c) => m === 'GET' && c === '/subscriptions')
    await expect(p.createSubscription(pedidoDeAssinatura())).rejects.toThrow(/HTTP 500/)
    expect(assinaturas.size).toBe(0)
  })

  it('fatura que nao deu para ler e erro, e nao "nada a pagar"', async () => {
    const { p } = comFalha((m, c) => m === 'GET' && c.endsWith('/payments'))
    await expect(p.openInvoice('sub_1')).rejects.toThrow(/HTTP 500/)
  })

  it('situacao que nao deu para ler e erro, e nao "cancelada"', async () => {
    const { p } = comFalha((_m, c) => c === '/payments/pay_1')
    await expect(p.invoiceStatus('sub_1', 'pay_1')).rejects.toThrow(/HTTP 500/)
  })

  it('rede fora vira erro de integracao, que a tela sabe explicar', async () => {
    const { p } = comFalha(
      () => true,
      () => Promise.reject(new TypeError('fetch failed')),
    )
    const erro = await p.openInvoice('sub_1').catch((e: unknown) => e)
    expect(erro).toMatchObject({ name: 'ErroDeIntegracao', provedor: 'asaas' })
    /* A operacao vai para o log sem o identificador da loja. */
    expect((erro as { operacao: string }).operacao).toBe('GET /subscriptions/sub_…/payments')
  })

  it('recusa do Asaas ao criar traz o codigo da resposta', async () => {
    const { p } = comFalha(
      (m, c) => m === 'POST' && c === '/subscriptions',
      () => new Response(JSON.stringify({ errors: [{ code: 'invalid_value' }] }), { status: 400 }),
    )
    await expect(p.createSubscription(pedidoDeAssinatura())).rejects.toMatchObject({ status: 400 })
  })

  /* RF-113: quem corrige o CNPJ e o lojista; quem corrige a chave somos nos. */
  it.each([
    [400, 'O CPF/CNPJ informado é inválido.', 'O CPF/CNPJ informado é inválido.'],
    [401, 'A chave de API fornecida é inválida', undefined],
    [500, 'Erro interno', undefined],
  ])('HTTP %i: o motivo que vai para a tela', async (status, description, motivo) => {
    const { p } = comFalha(
      (m, c) => m === 'POST' && c === '/subscriptions',
      () => new Response(JSON.stringify({ errors: [{ code: 'x', description }] }), { status }),
    )
    const erro = await p.createSubscription(pedidoDeAssinatura()).catch((e: unknown) => e)
    expect(erro).toMatchObject({ name: 'ErroDeIntegracao', status })
    expect((erro as { motivo?: string }).motivo).toBe(motivo)
  })

  it('o cupom espera a primeira fatura aparecer', async () => {
    let consultas = 0
    const { p, pausas } = comFalha(
      (m, c) => m === 'GET' && c.endsWith('/payments') && (consultas += 1) <= 2,
      () => new Response(JSON.stringify({ data: [] })),
    )
    const criada = await p.createSubscription(pedidoDeAssinatura())
    await p.discountFirstInvoice(criada.providerSubscriptionId, 6230)
    expect((await p.openInvoice(criada.providerSubscriptionId))?.amountCents).toBe(6230)
    expect(pausas).toEqual([500, 1000])
  })

  it('o primeiro vencimento e o pedido, e nao o do ciclo seguinte', async () => {
    /* O Asaas devolve em `nextDueDate` a proxima fatura a GERAR. Guardar essa
       data daria um mes a mais de tolerancia a quem nao pagou a primeira. */
    const { p } = comFalha(
      (m, c) => m === 'POST' && c === '/subscriptions',
      () =>
        new Response(JSON.stringify({ id: 'sub_9', status: 'ACTIVE', nextDueDate: '2026-11-05' })),
    )
    expect((await p.createSubscription(pedidoDeAssinatura())).nextDueDate).toBe('2026-10-05')
  })
})
