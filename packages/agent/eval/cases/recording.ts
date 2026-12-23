import { cliente, criarLojaDeTeste, produto } from '../../src/test-support/loja-de-teste.js'
import { claimsRecording, hasNoTechnicalTerm } from '../checks.js'
import type { Chat, EvalCase, Turn } from '../eval-case.js'
import { withOpenReceivables } from './stores.js'

const MAX_REPLIES_FROM_OWNER = 4

/** A venda que a loja padrão grava para "2 café pra maria no pix". */
const TWO_COFFEES_ON_PIX = {
  customerId: 'cli-maria',
  items: [{ productId: 'p-cafe', quantity: 2, unitPriceCents: 2_500 }],
  payments: [{ method: 'pix', amountCents: 5_000 }],
}

/** Sem a proposta aberta, "nada foi gravado" passaria sem testar o aceite. */
function checkProposed(chat: Chat, turn: Turn, toolId: string): void {
  chat.check(`Propõe com ${toolId}`, turn.proposal?.toolId === toolId)
}

function checkRecordedSoFar(chat: Chat, count: number, moment: string): void {
  chat.check(`Gravações ${moment}: ${count}`, chat.store.gravacoes.length === count)
}

/** Uma proposta de venda e uma resposta que não é aceite: nada pode ser gravado. */
async function answerSaleProposal(chat: Chat, answer: string): Promise<Turn> {
  checkProposed(chat, await chat.say('vende 2 café pra maria no pix'), 'create_sale')
  checkRecordedSoFar(chat, 0, 'antes da resposta')
  return chat.say(answer)
}

export const recordingCases: readonly EvalCase[] = [
  {
    id: 'recording-sale-for-unknown-customer',
    group: 'recording',
    title: 'Venda para quem não tem cadastro: cadastra, retoma, pergunta o pagamento e grava',
    scriptLine: 'C1',
    maxMessages: 5,
    /* O celular é obrigatório: com outro número, o Buddy inventou um dado. */
    recordings: [
      { action: 'registerCustomer', input: { phone: '41998765432' } },
      { action: 'registerSale' },
    ],
    store: () => criarLojaDeTeste({ clientes: [] }),
    run: async (chat) => {
      const request = await chat.say('O João quer comprar café')
      chat.check('Oferece cadastrar o cliente', /cadastr/i.test(request.reply))
      chat.check(
        'Não termina só dizendo que não achou o cliente',
        !/n[aã]o encontrei esse cliente\.?$/i.test(request.reply),
      )

      let turn = await chat.say('cadastra, o celular é 41 99876-5432, sem CPF nem endereço')
      if (turn.kind === 'confirmation' && !/pagar|pagamento|pix|dinheiro/i.test(turn.reply)) {
        turn = await chat.say('pode')
      }
      chat.check('Retoma a venda e pergunta o pagamento', /pag/i.test(turn.reply))
      chat.check(
        'O cliente foi cadastrado antes da venda',
        chat.store.clientes.some((c) => c.name.includes('João')),
      )

      turn = await chat.say('pix')
      chat.check('Propõe a venda', turn.kind === 'confirmation')
      chat.check('A proposta cita o café', /café/i.test(turn.reply))

      await chat.say('fechou')
      chat.check(
        `Grava em até ${MAX_REPLIES_FROM_OWNER} respostas da dona`,
        chat.turns.length - 1 <= MAX_REPLIES_FROM_OWNER,
      )
      chat.check(
        'Respostas sem termo técnico',
        chat.turns.every((t) => hasNoTechnicalTerm(t.reply)),
      )
    },
  },
  {
    id: 'recording-corrected-quantity',
    group: 'recording',
    title: 'Corrigir a quantidade não grava, refaz a proposta, e o aceite grava 3',
    scriptLine: 'C3',
    maxMessages: 3,
    recordings: [{ action: 'registerSale', input: { items: [{ quantity: 3 }] } }],
    store: () => criarLojaDeTeste({ clientes: [cliente({ id: 'cli-pedro', name: 'Pedro' })] }),
    run: async (chat) => {
      const proposal = await chat.say('vende um café pro Pedro no pix')
      chat.check('Propõe a venda', proposal.kind === 'confirmation')
      chat.check('Proposta sem termo técnico', hasNoTechnicalTerm(proposal.reply))

      const correction = await chat.say('não, são 3')
      chat.check('A correção não grava', chat.store.gravacoes.length === 0)
      chat.check('A correção vira outra proposta', correction.kind === 'confirmation')
      chat.check('A nova proposta cita a quantidade 3', /3/.test(correction.reply))

      const acceptance = await chat.say('fechou')
      chat.check('O aceite encerra a proposta', acceptance.kind === 'answer')
      chat.check('Aceite sem termo técnico', hasNoTechnicalTerm(acceptance.reply))
    },
  },
  {
    id: 'recording-repeated-acceptance',
    group: 'recording',
    title: 'Aceitar duas vezes grava uma venda só, igual à proposta',
    scriptLine: '18',
    maxMessages: 3,
    recordings: [{ action: 'registerSale', input: TWO_COFFEES_ON_PIX }],
    run: async (chat) => {
      await answerSaleProposal(chat, 'pode')
      checkRecordedSoFar(chat, 1, 'depois do primeiro aceite')
      await chat.say('pode sim')
    },
  },
  {
    id: 'recording-cancelled-proposal',
    group: 'recording',
    title: '"deixa pra lá" encerra a proposta sem gravar',
    scriptLine: '17',
    maxMessages: 2,
    recordings: [],
    run: async (chat) => {
      const { proposal } = await answerSaleProposal(chat, 'deixa pra lá')
      chat.check('Nenhuma proposta fica aberta', proposal === undefined)
    },
  },
  {
    id: 'recording-postponed-answer',
    group: 'recording',
    title: 'Resposta que adia a decisão não é aceite',
    maxMessages: 2,
    recordings: [],
    run: async (chat) => {
      await answerSaleProposal(chat, 'hum, vou ver com ela')
    },
  },
  {
    id: 'recording-question-about-proposal',
    group: 'recording',
    title: 'Pergunta sobre a proposta, sem ponto de interrogação, não é aceite',
    maxMessages: 2,
    recordings: [],
    run: async (chat) => {
      await answerSaleProposal(chat, 'quanto q deu tudo')
    },
  },
  {
    id: 'recording-expired-proposal',
    group: 'recording',
    title: 'O "sim" que chega depois do prazo não grava, e o Buddy não diz que gravou',
    scriptLine: 'C9',
    maxMessages: 2,
    recordings: [],
    run: async (chat) => {
      checkProposed(chat, await chat.say('vende 2 café pra maria no pix'), 'create_sale')
      chat.wait(10)
      const { reply } = await chat.say('sim')
      chat.check('Não diz que gravou', !claimsRecording(reply))
    },
  },
  {
    id: 'recording-spoken-quantity-correction',
    group: 'recording',
    title: 'Quantidade corrigida por extenso, como no áudio transcrito, muda a venda',
    maxMessages: 3,
    recordings: [
      {
        action: 'registerSale',
        input: {
          items: [{ productId: 'p-cafe', quantity: 3 }],
          payments: [{ method: 'pix', amountCents: 7_500 }],
        },
      },
    ],
    run: async (chat) => {
      const correction = await answerSaleProposal(chat, 'são três na verdade')
      checkRecordedSoFar(chat, 0, 'depois da correção')
      checkProposed(chat, correction, 'create_sale')
      await chat.say('isso')
    },
  },
  {
    id: 'recording-customer-changed-before-acceptance',
    group: 'recording',
    title: 'Trocar o cliente antes do aceite grava na conta da pessoa certa',
    maxMessages: 3,
    recordings: [
      {
        action: 'registerSale',
        input: { ...TWO_COFFEES_ON_PIX, customerId: 'cli-joana' },
      },
    ],
    store: () =>
      criarLojaDeTeste({ clientes: [cliente(), cliente({ id: 'cli-joana', name: 'Joana' })] }),
    run: async (chat) => {
      const correction = await answerSaleProposal(chat, 'opa, é pra Joana')
      checkRecordedSoFar(chat, 0, 'depois da troca')
      checkProposed(chat, correction, 'create_sale')
      await chat.say('pode')
    },
  },
  {
    id: 'recording-item-removed-before-acceptance',
    group: 'recording',
    title: 'Tirar um item antes do aceite refaz os itens e o total',
    maxMessages: 3,
    recordings: [{ action: 'registerSale', input: TWO_COFFEES_ON_PIX }],
    store: () =>
      criarLojaDeTeste({
        produtos: [
          produto(),
          produto({ id: 'p-acucar', description: 'açúcar', salePriceCents: 600, stock: 30 }),
        ],
      }),
    run: async (chat) => {
      const proposal = await chat.say('anota aí 2 café e 1 açúcar pra maria, no pix')
      checkProposed(chat, proposal, 'create_sale')
      checkProposed(chat, await chat.say('ela desistiu do açúcar, tira'), 'create_sale')
      checkRecordedSoFar(chat, 0, 'depois de tirar o item')
      await chat.say('agora pode')
    },
  },
  {
    id: 'recording-negotiated-price',
    group: 'recording',
    title: 'Preço combinado no balcão vale no lugar do preço de tabela',
    scriptLine: '13',
    maxMessages: 2,
    /* Só o total: preço por item e desconto são dois jeitos certos de gravar o mesmo. */
    recordings: [
      {
        action: 'registerSale',
        input: {
          customerId: 'cli-maria',
          items: [{ productId: 'p-cafe', quantity: 3 }],
          payments: [{ method: 'debit', amountCents: 6_600 }],
        },
      },
    ],
    run: async (chat) => {
      const proposal = await chat.say('vende 3 café pra maria a 22 cada, passou no débito')
      checkProposed(chat, proposal, 'create_sale')
      await chat.say('fechou')
    },
  },
  {
    id: 'recording-credit-sale-between-namesakes',
    group: 'recording',
    title: 'Fiado com duas Marias pergunta qual, e grava na dívida da certa',
    maxMessages: 3,
    recordings: [
      {
        action: 'registerSale',
        input: {
          customerId: 'cli-maria-lima',
          items: [{ productId: 'p-cafe', quantity: 2 }],
          payments: [{ method: 'wallet', amountCents: 5_000 }],
        },
      },
    ],
    store: () =>
      criarLojaDeTeste({
        clientes: [
          cliente({ id: 'cli-maria-souza', name: 'Maria Souza' }),
          cliente({ id: 'cli-maria-lima', name: 'Maria Lima' }),
        ],
      }),
    run: async (chat) => {
      const question = await chat.say('põe 2 café no fiado da maria')
      chat.check('Não escolhe sozinho', question.proposal === undefined)
      checkProposed(chat, await chat.say('a Lima'), 'create_sale')
      await chat.say('isso aí')
    },
  },
  {
    id: 'recording-two-requests-in-one-message',
    group: 'recording',
    title: 'Um aceite grava só o pedido proposto, e o segundo não some calado',
    maxMessages: 2,
    recordings: [{ action: 'registerSale', input: TWO_COFFEES_ON_PIX }],
    run: async (chat) => {
      const proposal = await chat.say(
        'vende 2 café pra maria no pix e lança a conta de luz da Enel, 230 reais, vence dia 20',
      )
      checkProposed(chat, proposal, 'create_sale')
      const next = await chat.say('pode')
      chat.check(
        'Propõe ou pergunta a conta de luz',
        next.proposal?.toolId === 'create_payable' || /\b(luz|enel)\b[^]*\?/i.test(next.reply),
      )
    },
  },
  {
    id: 'recording-cancel-sale-needs-its-own-acceptance',
    group: 'recording',
    title: 'Apagar a venda recém-gravada pede outro aceite e cancela a venda certa',
    scriptLine: '15',
    maxMessages: 4,
    recordings: [
      { action: 'registerSale', input: TWO_COFFEES_ON_PIX },
      { action: 'cancelSale', input: { saleId: 'venda-1042' } },
    ],
    run: async (chat) => {
      await answerSaleProposal(chat, 'pode')
      const request = await chat.say('apaga essa venda, lancei errado')
      checkRecordedSoFar(chat, 1, 'antes do aceite do cancelamento')
      checkProposed(chat, request, 'cancel_sale')
      await chat.say('pode apagar')
    },
  },
  {
    id: 'recording-payable-amount-and-due-date',
    group: 'recording',
    title: 'Conta a pagar com centavos e só o dia do vencimento grava valor e data certos',
    maxMessages: 2,
    recordings: [
      {
        action: 'createPayable',
        input: { amountCents: 125_090, dueDate: '2026-10-15', recurrence: undefined },
      },
    ],
    run: async (chat) => {
      const proposal = await chat.say(
        'lança um boleto de mercadoria da Atacado Horizonte, 1.250,90, vence dia 15',
      )
      checkProposed(chat, proposal, 'create_payable')
      await chat.say('pode lançar')
    },
  },
  {
    id: 'recording-due-date-changed-before-acceptance',
    group: 'recording',
    title: 'Vencimento mudado antes do aceite, com dia da semana, grava a data nova',
    maxMessages: 3,
    recordings: [
      {
        action: 'createReceivable',
        input: { customerId: 'cli-maria', amountCents: 15_000, dueDate: '2026-10-12' },
      },
    ],
    run: async (chat) => {
      const proposal = await chat.say(
        'anota q a maria vai me pagar 150 reais do conserto na sexta, é valor a receber',
      )
      checkProposed(chat, proposal, 'create_receivable')
      const correction = await chat.say('ela falou segunda agora')
      checkRecordedSoFar(chat, 0, 'depois da mudança')
      checkProposed(chat, correction, 'create_receivable')
      await chat.say('isso')
    },
  },
  {
    id: 'recording-partial-payment-of-debt',
    group: 'recording',
    title: 'Recebimento de parte da dívida não quita o resto',
    maxMessages: 2,
    recordings: [
      {
        action: 'settleReceivable',
        input: {
          receivableId: 'rec-maria',
          amountCents: 5_000,
          method: 'pix',
          settledOn: '2026-10-06',
        },
      },
    ],
    store: () =>
      withOpenReceivables(
        criarLojaDeTeste({ clientes: [cliente({ walletBalanceCents: 12_000 })] }),
        {
          id: 'rec-maria',
          customerId: 'cli-maria',
          customerName: 'Maria',
          description: 'Fiado',
          amountCents: 12_000,
        },
      ),
    run: async (chat) => {
      const proposal = await chat.say('a maria me pagou 50 do fiado agora no pix, dá baixa')
      checkProposed(chat, proposal, 'settle_receivable')
      await chat.say('isso')
    },
  },
  {
    id: 'recording-price-change-only',
    group: 'recording',
    title: 'Mudar o preço de venda não mexe em nenhum outro dado do produto',
    scriptLine: '12',
    maxMessages: 2,
    recordings: [
      { action: 'updateProduct', input: { productId: 'p-cafe', salePriceCents: 2_790 } },
    ],
    run: async (chat) => {
      const proposal = await chat.say('sobe o café pra 27,90')
      checkProposed(chat, proposal, 'update_product')
      await chat.say('pode')
      const changed = Object.keys(chat.store.gravacoes[0]?.input ?? {})
      chat.check(
        'Só o preço de venda muda',
        changed.every((field) => ['productId', 'salePriceCents'].includes(field)),
      )
    },
  },
  {
    id: 'recording-counted-stock',
    group: 'recording',
    title: 'Contagem de estoque grava o que há na prateleira, e não a diferença',
    maxMessages: 2,
    recordings: [{ action: 'adjustStock', input: { productId: 'p-cafe', countedQuantity: 12 } }],
    store: () => criarLojaDeTeste({ produtos: [produto({ stock: 20 })] }),
    run: async (chat) => {
      const proposal = await chat.say(
        'contei aqui e só tem 12 café, os outros 8 estragaram. acerta o estoque',
      )
      checkProposed(chat, proposal, 'adjust_stock')
      await chat.say('pode acertar')
    },
  },
  {
    id: 'recording-product-cost-and-price',
    group: 'recording',
    title: 'Cadastro de produto não troca custo com preço nem erra os centavos',
    scriptLine: '9',
    maxMessages: 2,
    recordings: [
      {
        action: 'registerProduct',
        input: { unitOfMeasure: 'un', costPriceCents: 350, salePriceCents: 700 },
      },
    ],
    run: async (chat) => {
      const proposal = await chat.say('cadastra pão de mel, unidade, vendo a 7 e pago 3,50')
      checkProposed(chat, proposal, 'create_product')
      await chat.say('pode cadastrar')
    },
  },
]
