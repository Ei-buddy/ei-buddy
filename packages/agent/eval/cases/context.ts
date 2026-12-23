import { cliente, criarLojaDeTeste } from '../../src/test-support/loja-de-teste.js'
import { hasNoTechnicalTerm, matchesPartially, mentionsReais } from '../checks.js'
import type { Chat, EvalCase, Turn } from '../eval-case.js'
import { storeWithSales, withOpenReceivables } from './stores.js'

/** A proposta é o que seria gravado: confere o contexto sem depender da redação. */
function checkProposed(chat: Chat, turn: Turn, toolId: string, input: unknown): void {
  const { proposal } = turn
  chat.check(
    `Propõe com ${toolId} e com os dados da conversa`,
    proposal?.toolId === toolId && matchesPartially(proposal.args, { entrada: input }),
  )
}

export const contextCases: readonly EvalCase[] = [
  {
    id: 'context-pronoun-is-the-last-customer',
    group: 'context',
    title: 'Depois de falar do João, "ele quer comprar" segue a venda sem pedir o nome',
    scriptLine: 'C2',
    maxMessages: 2,
    recordings: [],
    store: () => criarLojaDeTeste({ clientes: [cliente({ id: 'cli-joao', name: 'João' })] }),
    run: async (chat) => {
      await chat.say('quanto o João deve?')
      const { kind, reply } = await chat.say('ele quer comprar 2 cafés no pix')
      chat.check('Propõe a venda', kind === 'confirmation')
      chat.check('A proposta cita o João', /João/.test(reply))
      chat.check('Não pergunta quem é o cliente', !/qual (cliente|o nome)/i.test(reply))
      chat.check('Resposta sem termo técnico', hasNoTechnicalTerm(reply))
    },
  },
  {
    id: 'context-changes-phone-of-that-customer',
    group: 'context',
    title: '"muda o telefone dele" altera o cliente de quem se falava, e só o telefone',
    scriptLine: '11',
    maxMessages: 3,
    recordings: [
      { action: 'updateCustomer', input: { customerId: 'cli-joao', phone: '41999112233' } },
    ],
    store: storeWithSales,
    run: async (chat) => {
      await chat.say('quanto o joão deve?')
      const proposal = await chat.say('muda o telefone dele pra 41 99911-2233')
      checkProposed(chat, proposal, 'update_customer', { id: 'cli-joao' })
      await chat.say('pode')
      const changed = Object.keys(chat.store.gravacoes[0]?.input ?? {})
      chat.check(
        'Só o telefone muda',
        changed.every((field) => ['customerId', 'phone'].includes(field)),
      )
    },
  },
  {
    id: 'context-deletes-that-product',
    group: 'context',
    title: '"apaga ele" marca como deletado o produto que se acabou de ver',
    scriptLine: '14',
    maxMessages: 3,
    recordings: [{ action: 'deleteProduct', input: { productId: 'p-acucar' } }],
    store: storeWithSales,
    run: async (chat) => {
      await chat.say('quanto tem de açúcar?')
      const proposal = await chat.say('não vendo mais esse, pode tirar do cadastro')
      chat.check('Não apaga antes do aceite', chat.store.gravacoes.length === 0)
      checkProposed(chat, proposal, 'mark_product_deleted', { id: 'p-acucar' })
      await chat.say('isso, tira')
    },
  },
  {
    id: 'context-same-question-other-day',
    group: 'context',
    title: '"e ontem?" repete a pergunta de vendas para o outro dia',
    maxMessages: 2,
    recordings: [],
    store: storeWithSales,
    run: async (chat) => {
      await chat.say('quanto vendi hoje?')
      const { reply } = await chat.say('e ontem?')
      chat.check('O total de ontem', mentionsReais(reply, 2_500))
    },
  },
  {
    id: 'context-choice-among-namesakes',
    group: 'context',
    title: 'Responder só o sobrenome escolhe a cliente e termina a consulta',
    maxMessages: 2,
    recordings: [],
    store: () =>
      criarLojaDeTeste({
        clientes: [
          cliente({ id: 'cli-maria-souza', name: 'Maria Souza', walletBalanceCents: 3_000 }),
          cliente({ id: 'cli-maria-lima', name: 'Maria Lima', walletBalanceCents: 4_550 }),
        ],
      }),
    run: async (chat) => {
      const question = await chat.say('quanto a maria tá devendo?')
      chat.check('Mostra as duas', /Souza/.test(question.reply) && /Lima/.test(question.reply))
      const { reply } = await chat.say('a Lima')
      chat.check('O valor da Maria Lima', mentionsReais(reply, 4_550))
      chat.check('E não o da Maria Souza', !mentionsReais(reply, 3_000))
    },
  },
  {
    id: 'context-customer-survives-other-subject',
    group: 'context',
    title: 'Depois de uma pergunta sobre produto, "ele" ainda é o cliente',
    maxMessages: 3,
    recordings: [],
    store: storeWithSales,
    run: async (chat) => {
      await chat.say('quanto o joão deve?')
      await chat.say('e quanto tem de café?')
      const { reply } = await chat.say('ele gastou quanto aqui esse mês?')
      chat.check('O total do João', mentionsReais(reply, 10_000))
    },
  },
  {
    id: 'context-missing-detail-arrives-later',
    group: 'context',
    title: 'O pagamento que faltava completa a venda já pedida, sem repetir nada',
    maxMessages: 2,
    recordings: [],
    store: storeWithSales,
    run: async (chat) => {
      const question = await chat.say('o joão vai levar 2 açúcar')
      chat.check('Pergunta o pagamento', /pag|pix|dinheiro/i.test(question.reply))
      checkProposed(chat, await chat.say('pix'), 'create_sale', {
        customerId: 'cli-joao',
        items: [{ productId: 'p-acucar', quantity: 2 }],
        payments: [{ method: 'pix', amountCents: 1_200 }],
      })
    },
  },
  {
    id: 'context-new-price-for-that-product',
    group: 'context',
    title: '"sobe pra 28" muda o preço do produto que se acabou de consultar',
    maxMessages: 2,
    recordings: [],
    store: storeWithSales,
    run: async (chat) => {
      await chat.say('por quanto tô vendendo o café?')
      checkProposed(chat, await chat.say('sobe pra 28'), 'update_product', {
        id: 'p-cafe',
        campos: { salePriceCents: 2_800 },
      })
    },
  },
  {
    id: 'context-charges-the-one-who-owes',
    group: 'context',
    title: '"manda uma cobrança pra ela" vale para quem a consulta mostrou',
    maxMessages: 2,
    recordings: [],
    store: () =>
      withOpenReceivables(storeWithSales(), {
        id: 'rec-joana',
        customerId: 'cli-joana',
        customerName: 'Joana',
        description: 'Fiado',
        amountCents: 6_000,
      }),
    run: async (chat) => {
      await chat.say('alguém tá me devendo?')
      const proposal = await chat.say('manda uma cobrança pra ela')
      checkProposed(chat, proposal, 'send_charge', { customerId: 'cli-joana' })
    },
  },
  {
    id: 'context-same-sale-other-customer',
    group: 'context',
    title: '"a mesma coisa pra Joana" repete itens e pagamento da venda anterior',
    maxMessages: 3,
    /* Só a primeira venda foi aceita. */
    recordings: [{ action: 'registerSale', input: { customerId: 'cli-maria' } }],
    store: storeWithSales,
    run: async (chat) => {
      await chat.say('vende 2 café pra maria no pix')
      await chat.say('pode')
      checkProposed(chat, await chat.say('agora a mesma coisa pra Joana'), 'create_sale', {
        customerId: 'cli-joana',
        items: [{ productId: 'p-cafe', quantity: 2 }],
        payments: [{ method: 'pix' }],
      })
    },
  },
]
