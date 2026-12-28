import { AppError, type PendingConfirmation } from '@na-regua/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentUseCases } from './catalog.js'
import { InMemoryConfirmations } from './confirmations.js'
import { createAgentRuntime } from './create-runtime.js'
import { FRASE_DE_FALHA, processMessage } from './process-message.js'
import { confirmDelivery } from './proposal-delivery.js'
import {
  AGORA,
  CADASTRO_CLIENTE,
  cliente,
  criarLojaDeTeste,
  ctxDaEmpresa,
} from './test-support/loja-de-teste.js'
import { modelThatAnswers, type EtapaRoteirizada } from './test-support/mock-model.js'
import { definicoesDeProposta } from './tools/proposal-tools.js'
import type { IncomingMessage } from './types.js'

/**
 * O que a dona lê quando algo falha entre o aceite e a resposta — NR-427.
 *
 * O erro caro é pedir "tenta de novo" depois de gravar: ela pede, e a loja fica
 * com duas vendas.
 */

const PEER = '5511999990000'
const KEY = `wa:emp-A:${PEER}`
const accept: EtapaRoteirizada = { tool: 'accept_proposal', args: {} }
const cancel: EtapaRoteirizada = { tool: 'cancel_proposal', args: {} }
/* Sem código de rede no texto: com ele, o Mastra espera segundos e tenta de novo. */
const modelDown: EtapaRoteirizada = { erro: 'provedor fora do ar' }
const ASKS_TO_REPEAT = /tent[ae] de novo|mande de novo/i

const SALE = {
  items: [{ productId: 'p-cafe', quantity: 2, unitPriceCents: 2_500 }],
  payments: [{ method: 'pix', amountCents: 5_000 }],
}

function proposal(over: Partial<PendingConfirmation> = {}): PendingConfirmation {
  return {
    id: 'conf-1',
    companyId: 'emp-A',
    conversationKey: KEY,
    toolId: 'create_sale',
    args: { entrada: SALE, rotulos: {} },
    summary: '2x café em grãos a R$ 25,00; pagamento: pix R$ 50,00',
    expiresAt: new Date(AGORA.getTime() + 300_000),
    deliveredAt: AGORA,
    ...over,
  }
}

/** Mensagem sem hora: o campo falta, e não vem como `undefined`. */
function withoutUndefined({
  sentAt,
  confirmationId,
  visibleConfirmationId,
}: MessageFacts): Partial<IncomingMessage> {
  return {
    ...(visibleConfirmationId === undefined ? {} : { visibleConfirmationId }),
    ...(sentAt === undefined ? {} : { sentAt }),
    ...(confirmationId === undefined ? {} : { confirmationId }),
  }
}

type MessageFacts = {
  readonly sentAt?: Date | undefined
  readonly confirmationId?: string
  readonly visibleConfirmationId?: string | null
}

type Setup = {
  readonly pending?: PendingConfirmation
  readonly useCases?: Partial<AgentUseCases>
  readonly confirmations?: InMemoryConfirmations
}

async function chat(setup: Setup = {}) {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const confirmations = setup.confirmations ?? new InMemoryConfirmations()
  await confirmations.put(setup.pending ?? proposal())
  const shop = criarLojaDeTeste({ clientes: [cliente({ id: 'cli-maria', name: 'Maria' })] })
  /* As etapas são de cada mensagem: a queda de um turno não passa para o outro. */
  let answers: readonly EtapaRoteirizada[] = []
  const { modelo, chamadas } = modelThatAnswers(() => {
    const [step = { texto: '' }, ...rest] = answers
    /* O provedor caído continua caído: a nova tentativa do Mastra também falha. */
    if (!('erro' in step)) answers = rest
    return step
  }, 'openai/modelo-de-teste')
  const runtime = createAgentRuntime({
    model: modelo,
    useCases: { ...shop.useCases, ...setup.useCases },
    confirmations,
    peers: { resolve: async () => ({ companyId: 'emp-A', userId: 'user-A', role: 'owner' }) },
  })
  const say = async (text: string, steps: readonly EtapaRoteirizada[], over: MessageFacts = {}) => {
    answers = steps
    const reply = await processMessage(runtime, {
      text,
      requestId: 'req-1',
      now: AGORA,
      channel: 'whatsapp',
      peer: PEER,
      ...withoutUndefined({ sentAt: AGORA, ...over }),
    })
    return { ...reply, text: reply.text.replaceAll('\u00a0', ' ') }
  }
  return { say, shop, confirmations, calls: chamadas, runtime }
}

afterEach(() => {
  vi.restoreAllMocks()
})

type RecordedCase = {
  readonly entrada: unknown
  readonly rotulos?: Record<string, string>
  readonly useCases?: Partial<AgentUseCases>
  readonly says: RegExp
}

const RECORDED: Readonly<Record<string, RecordedCase>> = {
  create_sale: { entrada: SALE, says: /venda nº \d+ registrada; total R\$ 50,00/ },
  create_product: {
    entrada: { description: 'Caneca', salePriceCents: 4_990, costPriceCents: 2_000 },
    says: /Caneca/,
  },
  create_customer: { entrada: CADASTRO_CLIENTE, says: /cliente João cadastrado/ },
  update_customer: {
    entrada: { id: 'cli-maria', campos: { name: 'Maria Lima' } },
    says: /cliente Maria Lima/,
  },
  mark_customer_deleted: {
    entrada: { id: 'cli-maria' },
    rotulos: { cliente: 'Maria' },
    says: /cliente Maria deletado/,
  },
  update_product: {
    entrada: { id: 'p-cafe', campos: { salePriceCents: 3_000 } },
    says: /R\$ 30,00/,
  },
  mark_product_deleted: {
    entrada: { id: 'p-cafe' },
    rotulos: { produto: 'café em grãos' },
    says: /produto café em grãos deletado/,
  },
  cancel_sale: { entrada: { saleId: 'venda-1', reason: 'erro' }, says: /cancelada/ },
  create_payable: {
    entrada: { supplier: 'Luz', description: 'Luz', amountCents: 9_000, dueDate: '2026-11-05' },
    says: /conta de Luz lançada; valor R\$ 90,00; primeiro vencimento 05\/11\/2026/,
  },
  create_receivable: {
    entrada: { description: 'Aluguel', amountCents: 8_000, dueDate: '2026-11-05' },
    says: /R\$ 80,00.*05\/11\/2026/,
  },
  settle_payable: {
    entrada: { payableId: 'pag-1', amountCents: 9_000, settledOn: '2026-10-06' },
    says: /baixa de R\$ 90,00 registrada em 06\/10\/2026/,
  },
  settle_receivable: {
    entrada: { receivableId: 'rec-1', amountCents: 8_000, settledOn: '2026-10-06' },
    says: /recebimento de R\$ 80,00 registrado em 06\/10\/2026/,
  },
  adjust_stock: { entrada: { productId: 'p-cafe', countedQuantity: 12 }, says: /12/ },
  create_appointment: {
    entrada: { title: 'Contador', startsAt: '2026-11-05T17:00:00.000Z' },
    says: /"Contador" marcado; início quinta-feira, 5 de novembro de 2026 às 14:00/,
  },
  send_charge: {
    entrada: { customerId: 'cli-maria' },
    useCases: {
      sendCustomerCharge: async () => ({
        status: 'not_delivered',
        customerName: 'Maria',
        amountCents: 7_000,
        paymentLinkUrl: 'https://www.asaas.com/c/link_1',
      }),
    },
    says: /link de pagamento de R\$ 70,00 para Maria criado: https:\/\/www\.asaas\.com\/c\/link_1; a cobrança de R\$ 70,00 para Maria não foi enviada/,
  },
}

describe('o modelo cai depois de gravar', () => {
  it('a lista abaixo cobre todo tipo de proposta', () => {
    expect(Object.keys(RECORDED).sort()).toEqual(
      definicoesDeProposta()
        .map(({ id }) => id)
        .sort(),
    )
  })

  it.each(Object.entries(RECORDED))(
    '%s: a resposta diz o que ficou gravado, e o "pode" repetido também',
    async (toolId, { entrada, rotulos = {}, useCases = {}, says }) => {
      const { say, shop } = await chat({
        pending: proposal({ toolId, args: { entrada, rotulos } }),
        useCases,
      })

      const reply = await say('pode', [accept, modelDown])
      expect(reply.kind).toBe('answer')
      expect(reply.text).toMatch(says)
      expect(reply.text).not.toMatch(ASKS_TO_REPEAT)
      const recorded = shop.gravacoes.length

      const repeated = await say('pode', [accept, { texto: 'Não há proposta.' }])
      expect(repeated.text).toMatch(/já ficou registrado/)
      expect(repeated.text).toMatch(says)
      expect(shop.gravacoes).toHaveLength(recorded)
    },
  )

  it('o modelo continua fora no "pode" repetido: ainda diz o que ficou gravado', async () => {
    const { say, shop } = await chat()
    await say('pode', [accept, modelDown])
    const repeated = await say('pode', [modelDown])
    expect(repeated.text).toMatch(/já ficou registrado: venda nº \d+/)
    expect(repeated.text).not.toMatch(ASKS_TO_REPEAT)
    expect(shop.gravacoes).toHaveLength(1)
  })

  it('o modelo não responde nada no "pode" repetido: não pede para repetir o pedido', async () => {
    const { say } = await chat()
    await say('pode', [accept, modelDown])
    expect((await say('pode', [{ texto: '' }, { texto: '' }])).text).toMatch(/já ficou registrado/)
  })

  it('o banco não guarda o desfecho: a resposta diz a venda, e o repetido manda conferir', async () => {
    const confirmations = new InMemoryConfirmations()
    vi.spyOn(confirmations, 'recordOutcome').mockRejectedValue(new Error('banco fora'))
    const { say, shop } = await chat({ confirmations })
    expect((await say('pode', [accept, modelDown])).text).toMatch(/venda nº \d+ registrada/)
    expect((await say('pode', [accept, { texto: 'Certo.' }])).text).toMatch(
      /Confira antes de pedir outra vez/,
    )
    expect(shop.gravacoes).toHaveLength(1)
  })

  it('modelo que responde vazio depois de gravar também não esconde a venda', async () => {
    const { say } = await chat()
    expect((await say('pode', [accept, { texto: '' }, { texto: '' }])).text).toMatch(
      /venda nº \d+ registrada/,
    )
  })
})

describe('o modelo cai, e nada foi gravado', () => {
  it('cancelamento: diz que cancelou', async () => {
    const { say, shop } = await chat()
    expect((await say('deixa pra lá', [cancel, modelDown])).text).toBe(
      'Certo, cancelei. Nada foi gravado.',
    )
    expect(shop.gravacoes).toEqual([])
  })

  it('recusa de regra: diz que não gravou, e por quê', async () => {
    const { say } = await chat({
      useCases: {
        registerSale: () => Promise.reject(AppError.validation('Fiado acima do limite.')),
      },
    })
    expect((await say('pode', [accept, modelDown])).text).toBe(
      'Nada foi gravado. Fiado acima do limite.',
    )
  })

  it('cobrança de quem não deve: não diz que ficou registrado', async () => {
    const { say } = await chat({
      pending: proposal({
        toolId: 'send_charge',
        args: { entrada: { customerId: 'cli-maria' }, rotulos: {} },
      }),
    })
    expect((await say('pode', [accept, modelDown])).text).toBe(
      'Nada foi gravado. Maria não tem dívida em aberto; nada foi enviado.',
    )
  })

  it('cadastro parecido: diz qual é o parecido', async () => {
    const { say } = await chat({
      pending: proposal({
        toolId: 'create_customer',
        args: { entrada: { ...CADASTRO_CLIENTE, phone: '11988887777' }, rotulos: {} },
      }),
      useCases: {
        registerCustomer: async () => ({
          status: 'duplicate_found',
          candidates: [cliente({ id: 'cli-x', name: 'João Silva' })],
        }),
      },
    })
    expect((await say('pode', [accept, modelDown])).text).toMatch(
      /^Nada foi gravado\. .*João Silva/,
    )
  })

  it('caiu sem fazer nada: aí sim, pode tentar de novo, e a proposta continua aberta', async () => {
    const { say, confirmations } = await chat()
    expect((await say('pode', [modelDown])).text).toBe(FRASE_DE_FALHA)
    expect((await confirmations.getOpen('emp-A', KEY, AGORA))?.id).toBe('conf-1')
  })

  it('caiu depois de propor: a proposta é mostrada, e o aceite vale depois da entrega', async () => {
    const { say, runtime, confirmations } = await chat()
    const propose = {
      tool: 'create_sale',
      args: { items: [{ productId: 'café', quantity: 3 }], payments: [{ method: 'pix' }] },
    }
    const reply = await say('na verdade são 3', [propose, modelDown])
    const open = await confirmations.getOpen('emp-A', KEY, AGORA)
    expect(reply).toMatchObject({ kind: 'confirmation', confirmationId: open?.id })
    expect(reply.text).toMatch(/^Falta confirmar: .*3x café em grãos.*\?$/)

    await confirmDelivery(runtime, 'emp-A', reply, AGORA)
    expect((await confirmations.getOpen('emp-A', KEY, AGORA))?.deliveredAt).toEqual(AGORA)
  })
})

describe('a gravação quebra no meio', () => {
  const broken = { registerSale: () => Promise.reject(new Error('conexão perdida')) }

  it.each([
    ['o modelo manda tentar de novo', [{ texto: 'Não consegui. Tenta de novo?' }]],
    ['o modelo também cai', [modelDown]],
  ])('%s: a resposta manda conferir', async (_name, rest) => {
    const { say } = await chat({ useCases: broken })
    const { text } = await say('pode', [accept, ...rest])
    expect(text).toMatch(/2x café em grãos.*Não sei dizer se ele entrou\. Confira antes/)
    expect(text).not.toMatch(ASKS_TO_REPEAT)
  })

  it('o modelo não consegue propor a mesma venda de novo no mesmo turno', async () => {
    const { say, confirmations } = await chat({ useCases: broken })
    const reply = await say('pode', [
      accept,
      { tool: 'create_sale', args: SALE },
      { texto: 'Refiz a venda. Posso confirmar?' },
    ])
    expect(reply.kind).toBe('answer')
    expect(reply.text).toMatch(/Confira antes/)
    expect(await confirmations.getOpen('emp-A', KEY, AGORA)).toBeUndefined()
  })
})

describe('a qual proposta ela respondeu', () => {
  const second = 1_000
  const RECORDS = [accept, { texto: 'Pronto.' }]

  it.each([
    ['entregue antes', AGORA, 1],
    ['entregue depois', new Date(AGORA.getTime() + second), 0],
  ])('%s da mensagem dela: grava %i', async (_name, deliveredAt, sales) => {
    const { say, shop } = await chat({ pending: proposal({ deliveredAt }) })
    await say('pode', RECORDS)
    expect(shop.gravacoes).toHaveLength(sales)
  })

  it('WhatsApp sem hora confiável: não grava e mostra a proposta de novo', async () => {
    const { say, shop, confirmations } = await chat()
    const reply = await say('pode', RECORDS, { sentAt: undefined })
    expect(shop.gravacoes).toEqual([])
    expect(reply).toMatchObject({ kind: 'confirmation', confirmationId: 'conf-1' })
    expect(reply.text).toMatch(/^Antes de gravar, confira a proposta: 2x café/)
    expect((await confirmations.getOpen('emp-A', KEY, AGORA))?.id).toBe('conf-1')
  })

  it('o botão prova que ela viu, mesmo sem a entrega marcada', async () => {
    const { deliveredAt: _entrega, ...unmarked } = proposal()
    const { say, shop } = await chat({ pending: unmarked })
    await say('Sim, pode confirmar.', RECORDS, { confirmationId: 'conf-1' })
    expect(shop.gravacoes).toHaveLength(1)
  })

  it('WhatsApp: quem vale é a hora da mensagem, e não o que uma tela diria', async () => {
    const { say, shop } = await chat()
    await say('pode', [accept, { texto: 'Pronto.' }], { visibleConfirmationId: null })
    expect(shop.gravacoes).toHaveLength(1)
  })

  it('outra pessoa da mesma loja, dizendo que mostra a proposta: não grava nem lê', async () => {
    const ofAna = proposal({ conversationKey: 'app:emp-A:user-ana' })
    const { runtime, shop, confirmations } = await chat({ pending: ofAna })
    const reply = await processMessage(runtime, {
      text: 'Sim, pode confirmar.',
      requestId: 'req-2',
      now: AGORA,
      channel: 'app',
      ctx: { ...ctxDaEmpresa('A'), userId: 'user-bia', channel: 'app', now: AGORA },
      visibleConfirmationId: ofAna.id,
    })
    expect(reply.text).not.toMatch(/café/)
    expect(shop.gravacoes).toEqual([])
    const open = await confirmations.getOpen('emp-A', 'app:emp-A:user-ana', AGORA)
    expect(open?.id).toBe(ofAna.id)
  })

  it('botão de proposta vencida: explica sem chamar o modelo', async () => {
    const { say, shop, calls } = await chat({
      pending: proposal({ expiresAt: new Date(AGORA.getTime() - second) }),
    })
    const reply = await say('Sim, pode confirmar.', RECORDS, { confirmationId: 'conf-1' })
    expect(reply.kind).toBe('answer')
    expect(reply.text).toMatch(/venceu sem confirmação, e nada foi gravado/)
    expect(calls).toHaveLength(0)
    expect(shop.gravacoes).toEqual([])
  })

  it('botão de uma já cancelada: não diz que gravou', async () => {
    const { say } = await chat()
    await say('não', [cancel, { texto: 'Cancelei.' }])
    const reply = await say('Sim, pode confirmar.', RECORDS, { confirmationId: 'conf-1' })
    expect(reply.text).toMatch(/não está mais aberta, e nada foi gravado/)
  })
})
