import type { IssueInvoiceRequest } from '@na-regua/contracts'
import { InMemoryInvoices } from '@na-regua/core'
import { createFakeInvoiceIssuer, criarEmissorFalsoComGuarda } from '@na-regua/fiscal'
import { createFakeMessageSender } from '@na-regua/whatsapp'
import { describe, expect, it } from 'vitest'
import { QUEUES } from '../queues.js'
import { ehPermanente } from '../retry.js'
import { consumirCobranca } from './charge-overdue.js'
import { consumidorDe, filasSemConsumidor } from './index.js'
import { consumirEmissao } from './invoice-issue.js'
import { consumeInvoiceResume } from './invoice-resume.js'
import type { ConsumerDeps, RecebivelVencido } from './types.js'
import { consumirEnvio, mascarar } from './whatsapp-send.js'

const AGORA = new Date('2026-09-02T12:00:00.000Z')

type Enfileirado = { readonly queue: string; readonly payload: unknown }

/** A guarda com o pedido da `venda-1` gravado, como a api deixa antes da fila. */
function requested(): InMemoryInvoices {
  const store = new InMemoryInvoices(() => AGORA)
  void store.open('empresa-1', 'venda-1', { requestedAt: AGORA, requestedBy: null })
  return store
}

function deps(over: Partial<ConsumerDeps> = {}) {
  const enfileirados: Enfileirado[] = []
  const d: ConsumerDeps = {
    ambienteFiscal: 'homologacao',
    invoices: createFakeInvoiceIssuer(),
    invoiceRequests: requested(),
    messages: createFakeMessageSender(),
    overdue: { listOverdue: async () => [] },
    enqueue: { add: async (queue, payload) => void enfileirados.push({ queue, payload }) },
    now: () => AGORA,
    conversations: {
      deleteMessagesOlderThan: async () => 0,
      closeConversationsWithoutMessages: async () => 0,
    },
    listTenantIds: async () => [],
    ...over,
  }
  return { d, enfileirados }
}

const pedidoDeEmissao = {
  companyId: 'empresa-1',
  saleId: 'venda-1',
  series: 1,
  items: [
    {
      productId: 'prod-cafe',
      description: 'Cafe 500g',
      quantity: 1,
      unitPriceCents: 1990,
      unitOfMeasure: 'un',
      ncm: '09011110',
      cfop: '5102',
      taxSituationCode: '102',
    },
  ],
  payments: [{ method: 'cash', amountCents: 1990 }],
  requestedAt: AGORA.toISOString(),
}

describe('emissao fiscal — RNF-004', () => {
  it('nota autorizada conclui o job com a chave', async () => {
    const { d } = deps()

    const r = await consumirEmissao(d, pedidoDeEmissao)

    expect(r.outcome).toBe('authorized')
    expect(r.detalhes?.accessKey).toBeTruthy()
  })

  /*
   * A virada de ambiente — NR-264. Pedido de teste que sobrou na fila nao pode
   * sair como nota de verdade, com imposto, e o emissor nem e chamado.
   */
  it.each([
    ['homologacao', 'producao', 'outro-ambiente'],
    ['producao', 'homologacao', 'outro-ambiente'],
    /* De antes do campo existir: tudo era homologacao. */
    [undefined, 'producao', 'outro-ambiente'],
    [undefined, 'homologacao', 'authorized'],
    ['producao', 'producao', 'authorized'],
  ] as const)('pedido em %s, worker em %s: %s', async (pedidoEm, ambienteFiscal, desfecho) => {
    let emitiu = 0
    const emissor = createFakeInvoiceIssuer()
    const { d } = deps({
      ambienteFiscal,
      invoices: {
        issue: async (r) => {
          emitiu += 1
          return emissor.issue(r)
        },
        consult: (r) => emissor.consult(r),
        cancel: (r) => emissor.cancel(r),
      },
    })

    const r = await consumirEmissao(d, {
      ...pedidoDeEmissao,
      ...(pedidoEm === undefined ? {} : { environment: pedidoEm }),
    })

    expect(r.outcome).toBe(desfecho)
    expect(emitiu).toBe(desfecho === 'authorized' ? 1 : 0)
  })

  /**
   * O ponto da tarefa. Retentar uma rejeicao reenviaria o mesmo XML invalido
   * cinco vezes, com espera crescente, para receber cinco vezes a mesma
   * recusa — escondendo do lojista por quarenta segundos que a nota nao saiu.
   * O que resolve e alguem corrigir o cadastro.
   */
  it('rejeicao CONCLUI o job em vez de lancar', async () => {
    const { d } = deps({
      invoices: createFakeInvoiceIssuer({
        rejeitarCom: { code: '539', message: 'Duplicidade de NF-e' },
      }),
    })

    const r = await consumirEmissao(d, pedidoDeEmissao)

    expect(r.outcome).toBe('rejected')
  })

  /* Contingencia e desfecho valido (RF-052): retentar geraria uma SEGUNDA nota
     para a mesma venda, e nota duplicada e problema fiscal. */
  it('contingencia CONCLUI o job em vez de lancar', async () => {
    const { d } = deps({ invoices: createFakeInvoiceIssuer({ sefazDisponivel: false }) })

    const r = await consumirEmissao(d, pedidoDeEmissao)

    expect(r.outcome).toBe('contingency')
  })

  /* Falha de infraestrutura DEVE subir: engolir aqui transformaria uma SEFAZ
     fora do ar em nota que nunca sai e ninguem procura. */
  it('falha de infraestrutura sobe, para o BullMQ retentar', async () => {
    const { d } = deps({
      invoices: {
        issue: async () => {
          throw new Error('ECONNRESET')
        },
        /* Este consumidor so emite: cancelar e consultar nao passam por ele, e
           lancar deixa isso explicito em vez de devolver um valor plausivel. */
        cancel: async () => {
          throw new Error('nao usado')
        },
        consult: async () => {
          throw new Error('nao usado')
        },
      },
    })

    await expect(consumirEmissao(d, pedidoDeEmissao)).rejects.toThrow('ECONNRESET')
  })

  /* A venda foi estornada enquanto o job esperava: o banco diz, e nao a fila — TRI-038. */
  it('pedido retirado pelo estorno conclui sem emitir', async () => {
    const invoiceRequests = requested()
    await invoiceRequests.withdraw('empresa-1', 'venda-1')
    const { d } = deps({ invoiceRequests })

    const r = await consumirEmissao(d, pedidoDeEmissao)

    expect(r.outcome).toBe('rejected')
    expect(await d.invoices.consult({ companyId: 'empresa-1', saleId: 'venda-1' })).toBeUndefined()
  })

  /* O job e uma copia de quando a nota foi pedida: a venda pode ter mudado — TRI-094. */
  it('job com o conteudo antigo: a nota sai pelo que a venda e agora', async () => {
    const sent: IssueInvoiceRequest[] = []
    const issuer = createFakeInvoiceIssuer()
    const { items, payments } = pedidoDeEmissao as unknown as IssueInvoiceRequest
    const { d } = deps({
      invoices: {
        issue: (r) => (sent.push(r), issuer.issue(r)),
        consult: (r) => issuer.consult(r),
        cancel: (r) => issuer.cancel(r),
      },
      pendingInvoices: {
        listCompanies: async () => [],
        sales: {
          forInvoice: async (_companyId, saleId) => ({
            saleId,
            items: items.map((i) => ({ ...i, quantity: 3, returnedQuantity: 1 })),
            returnedAmountCents: 1990,
            payments: payments.map((p) => ({ ...p, amountCents: 5970 })),
            recipient: undefined,
          }),
        },
      },
    })
    const stale = { ...pedidoDeEmissao, items: [{ ...items[0]!, quantity: 3 }] }

    expect((await consumirEmissao(d, stale)).outcome).toBe('authorized')
    expect(sent).toMatchObject([
      { items: [{ quantity: 2 }], payments: [{ method: 'cash', amountCents: 3980 }] },
    ])
  })

  /* Payload malformado nao melhora na quinta tentativa: quem enfileirou errou. */
  it('payload invalido e falha PERMANENTE, sem retentar', async () => {
    const { d } = deps()

    try {
      await consumirEmissao(d, { saleId: 'venda-1' })
      expect.fail('deveria ter recusado')
    } catch (erro) {
      expect(ehPermanente(erro)).toBe(true)
    }
  })
})

describe('envio de mensagem', () => {
  const envio = {
    companyId: 'empresa-1',
    to: '5541999990000',
    body: 'Ola!',
    consent: { basis: 'own_user' as const },
    idempotencyKey: 'msg-1',
    requestedAt: AGORA.toISOString(),
  }

  it('envio bem-sucedido conclui com o id do provedor', async () => {
    const { d } = deps()

    const r = await consumirEnvio(d, envio)

    expect(r.outcome).toBe('sent')
    expect(r.detalhes?.messageId).toBeTruthy()
  })

  /**
   * Aqui o motivo de nao retentar e legal, nao tecnico: se o provedor recusou
   * por falta de consentimento (RF-016), cada nova tentativa e outra tentativa
   * de contatar quem nao quer ser contatado.
   */
  it('recusa CONCLUI o job — insistir automaticamente seria o defeito', async () => {
    const { d } = deps({
      messages: createFakeMessageSender({
        recusas: { '5541999990000': 'blocked_by_recipient' },
      }),
    })

    const r = await consumirEnvio(d, envio)

    expect(r.outcome).toBe('rejected')
  })

  it('payload invalido e falha permanente', async () => {
    const { d } = deps()

    try {
      await consumirEnvio(d, { ...envio, body: '' })
      expect.fail('deveria ter recusado')
    } catch (erro) {
      expect(ehPermanente(erro)).toBe(true)
    }
  })

  /* Log de fila e agregado e fica retido: numero inteiro ali vira lista de
     contatos num lugar que ninguem trata como dado pessoal. */
  it('o telefone sai mascarado no resultado', async () => {
    const { d } = deps()

    const r = await consumirEnvio(d, envio)

    expect(r.detalhes?.to).toBe('****0000')
    expect(String(r.detalhes?.to)).not.toContain('554199999')
  })

  it.each([
    ['5541999990000', '****0000'],
    ['+55 (41) 99999-1234', '****1234'],
    ['123', '****'],
  ])('mascara %s como %s', (entrada, esperado) => {
    expect(mascarar(entrada)).toBe(esperado)
  })
})

describe('varredura de cobranca', () => {
  const vencido = (over: Partial<RecebivelVencido> = {}): RecebivelVencido => ({
    companyId: 'empresa-1',
    receivableId: 'rec-1',
    customerName: 'Dona Marta',
    phone: '5541999990000',
    amountCents: 5_000,
    dueDate: '2026-08-20',
    ...over,
  })

  /**
   * Um job por mensagem, e nao trezentos envios dentro de um. Se o job falhasse
   * no envio 280, retentar reenviaria os 279 primeiros — e quem ja recebeu a
   * cobranca receberia de novo.
   */
  it('enfileira um envio por vencido, em vez de enviar direto', async () => {
    const { d, enfileirados } = deps({
      overdue: {
        listOverdue: async () => [
          vencido({ receivableId: 'rec-1' }),
          vencido({ receivableId: 'rec-2' }),
        ],
      },
    })

    const r = await consumirCobranca(d)

    expect(enfileirados).toHaveLength(2)
    expect(enfileirados[0]?.queue).toBe(QUEUES.whatsappSend)
    expect(r.detalhes?.enfileirados).toBe(2)
  })

  it('usa a data de hoje do contexto, nao o relogio real', async () => {
    let recebido = ''
    const { d } = deps({
      overdue: {
        listOverdue: async (hoje) => {
          recebido = hoje
          return []
        },
      },
    })

    await consumirCobranca(d)

    expect(recebido).toBe('2026-09-02')
  })

  /* Parar no primeiro erro deixaria os demais sem cobranca por causa de um. */
  it('uma falha ao enfileirar nao derruba as outras', async () => {
    let chamadas = 0
    const { d } = deps({
      overdue: {
        listOverdue: async () => [
          vencido({ receivableId: 'rec-1' }),
          vencido({ receivableId: 'rec-2' }),
          vencido({ receivableId: 'rec-3' }),
        ],
      },
      enqueue: {
        add: async () => {
          chamadas += 1
          if (chamadas === 2) throw new Error('Redis instavel')
        },
      },
    })

    const r = await consumirCobranca(d)

    expect(r.detalhes?.enfileirados).toBe(2)
    expect(r.detalhes?.falhas).toEqual(['rec-2'])
  })

  /* "Varredura concluida" sem numero nao distingue trezentas cobrancas de zero. */
  it('sem vencidos, o resultado diz zero em vez de so "ok"', async () => {
    const { d } = deps()

    const r = await consumirCobranca(d)

    expect(r.detalhes).toMatchObject({ vencidos: 0, enfileirados: 0 })
  })

  it('a mensagem traz o nome do cliente e o dia do vencimento', async () => {
    const { d, enfileirados } = deps({ overdue: { listOverdue: async () => [vencido()] } })

    await consumirCobranca(d)

    const corpo = String((enfileirados[0]?.payload as { body: string }).body)
    expect(corpo).toContain('Dona Marta')
    expect(corpo).toContain('20/08')
  })
})

describe('registro de consumidores', () => {
  it.each([
    QUEUES.invoiceIssue,
    QUEUES.whatsappSend,
    QUEUES.chargeOverdue,
    QUEUES.conversationPurge,
  ])('%s tem consumidor', (fila) => {
    expect(consumidorDe(fila)).toBeDefined()
  })

  /* O tipo diz que faltam, em vez de esconder num default que trata tudo igual
     — senao o dia em que alguem cria fila e esquece o consumidor e um dia em
     que jobs somem em silencio. */
  it('as filas sem consumidor sao declaradas, nao escondidas', () => {
    expect(filasSemConsumidor()).toEqual([QUEUES.bankSync, QUEUES.webhookProcess])
  })
})

describe('retomar as notas paradas — TRI-039', () => {
  const HOUR = 3_600_000
  let now = AGORA

  /** Uma loja com a nota da `venda-1` pedida e esquecida ha uma hora. */
  function stuck() {
    now = AGORA
    const store = new InMemoryInvoices(() => now)
    void store.open('empresa-1', 'venda-1', { requestedAt: AGORA, requestedBy: null })
    now = new Date(AGORA.getTime() + HOUR)
    const { items, payments } = pedidoDeEmissao as unknown as IssueInvoiceRequest
    const { d } = deps({
      now: () => now,
      invoices: criarEmissorFalsoComGuarda(store),
      invoiceRequests: store,
      pendingInvoices: {
        listCompanies: async () => ['empresa-1'],
        sales: {
          forInvoice: async (_companyId, saleId) => ({
            saleId,
            items: items.map((i) => ({ ...i, returnedQuantity: 0 })),
            returnedAmountCents: 0,
            payments,
            recipient: undefined,
          }),
        },
      },
    })
    return { d, store }
  }

  it('a nota sai sem ninguem pedir de novo, e a volta seguinte nao tem o que fazer', async () => {
    const { d, store } = stuck()
    expect(await consumeInvoiceResume(d)).toEqual({
      outcome: 'resumed',
      detalhes: { resolved: 1, stillPending: 0 },
    })
    expect(await store.situationOf('empresa-1', 'venda-1')).toEqual({ status: 'authorized' })
    expect(await consumeInvoiceResume(d)).toMatchObject({ detalhes: { resolved: 0 } })
  })

  it('nota que aparece autorizada em venda estornada falha o job, para avisar o time', async () => {
    const { d, store } = stuck()
    await d.invoices.issue({ ...pedidoDeEmissao } as unknown as IssueInvoiceRequest)
    const issued = await store.findBySale('empresa-1', 'venda-1')

    /* O envio saiu e a resposta se perdeu: aqui a nota ainda consta como pedida. */
    const lost = new InMemoryInvoices(() => now)
    now = AGORA
    await lost.open('empresa-1', 'venda-1', { requestedAt: AGORA, requestedBy: null })
    await lost.markSent({
      companyId: 'empresa-1',
      saleId: 'venda-1',
      requestedAt: AGORA.toISOString(),
    })
    lost.reversedSales.add('venda-1')
    now = new Date(AGORA.getTime() + 25 * HOUR)

    await expect(
      consumeInvoiceResume({
        ...d,
        invoiceRequests: lost,
        invoices: { ...d.invoices, consult: async () => issued?.resultado },
      }),
    ).rejects.toThrow(/venda ja estornada.*venda-1/)
  })

  it('sem banco nao ha o que varrer', async () => {
    expect((await consumeInvoiceResume(deps().d)).outcome).toBe('skipped')
  })
})
