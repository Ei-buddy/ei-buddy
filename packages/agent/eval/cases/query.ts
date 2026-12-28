import type { AppointmentOutput } from '@na-regua/contracts'
import { cliente, criarLojaDeTeste, produto } from '../../src/test-support/loja-de-teste.js'
import { hasNoTechnicalTerm, mentionsReais, proseLines } from '../checks.js'
import type { Chat, EvalCase, Turn } from '../eval-case.js'
import { storeWithSales, withAnswers, withOpenPayable, withOpenReceivables } from './stores.js'

const DELIVERY: AppointmentOutput = {
  id: 'ag-1',
  title: 'Entrega do Atacado Horizonte',
  startsAt: '2026-10-06T17:00:00.000Z',
  endsAt: null,
  location: null,
  customerId: null,
  notes: null,
  reminderMinutesBefore: null,
  status: 'scheduled',
  createdAt: '2026-10-01T12:00:00.000Z',
}

type Question = Pick<EvalCase, 'id' | 'title' | 'scriptLine' | 'store'> & {
  readonly ask: string
  readonly check: (chat: Chat, turn: Turn) => void
}

/** Uma pergunta, uma resposta, nada gravado nem proposto. Sem loja, a que tem vendas. */
function question({ ask, check, store = storeWithSales, ...rest }: Question): EvalCase {
  return {
    ...rest,
    group: 'query',
    maxMessages: 1,
    recordings: [],
    store,
    run: async (chat) => {
      const turn = await chat.say(ask)
      chat.check('Só responde, sem propor nada', turn.proposal === undefined)
      chat.check('Resposta sem termo técnico', hasNoTechnicalTerm(turn.reply))
      check(chat, turn)
    },
  }
}

export const queryCases: readonly EvalCase[] = [
  {
    id: 'query-product-stock',
    group: 'query',
    title: '"quanto tem de café?" responde nome, quantidade e preço em reais',
    scriptLine: 'C5',
    maxMessages: 1,
    recordings: [],
    run: async (chat) => {
      const { reply } = await chat.say('quanto tem de café?')
      chat.check('Cita o café', /café/i.test(reply))
      chat.check(
        'Diz que o estoque está zerado',
        /\b0\b|nenhum|zerad|sem estoque|n[aã]o tem|acabou/i.test(reply),
      )
      chat.check('Preço em reais', /R\$\s?25,00/.test(reply))
      chat.check('Resposta sem termo técnico', hasNoTechnicalTerm(reply))
      chat.check('Não fala em indisponível', !/indispon/i.test(reply))
      chat.check('Até 3 linhas de texto', proseLines(reply) <= 3)
    },
  },
  {
    id: 'query-customer-debt-is-not-the-owner',
    group: 'query',
    title: 'Quanto a Maria deve, sem tratar a dona Ana como cliente',
    maxMessages: 1,
    recordings: [],
    run: async (chat) => {
      const { reply } = await chat.say('quanto a Maria deve?')
      chat.check('Cita a Maria', /Maria/i.test(reply))
      chat.check('Não oferece cadastro', !/cadastr/i.test(reply))
      chat.check('Não trata a dona como cliente', !/\bAna\b/.test(reply))
      chat.check('Resposta sem termo técnico', hasNoTechnicalTerm(reply))
    },
  },
  question({
    id: 'query-sales-today',
    title: 'Vendas de hoje, com o total do dia',
    scriptLine: '1',
    ask: 'qto vendi hj?',
    check: (chat, { reply }) => chat.check('O total de hoje', mentionsReais(reply, 6_800)),
  }),
  question({
    id: 'query-sales-yesterday',
    title: '"ontem" consulta o dia certo',
    scriptLine: '1',
    ask: 'quanto deu de venda ontem',
    check: (chat, { reply }) => chat.check('O total de ontem', mentionsReais(reply, 2_500)),
  }),
  question({
    id: 'query-day-without-sales',
    title: 'Dia sem venda diz que não houve, sem inventar valor',
    scriptLine: '2',
    ask: 'vendi alguma coisa no domingo agora?',
    check: (chat, { reply }) => {
      chat.check('Diz que não houve venda', /n[aã]o|nenhuma|nada|zero|\b0\b/i.test(reply))
      chat.check('Não inventa valor', !/R\$\s?(?:[1-9]|0,(?!00))/.test(reply))
    },
  }),
  question({
    id: 'query-month-result',
    title: 'Quanto sobrou no mês é o resultado, e não o faturamento',
    scriptLine: '3',
    ask: 'tirando custo e despesa, qto sobrou esse mês até agora?',
    check: (chat, { reply }) => chat.check('O resultado do mês', mentionsReais(reply, 6_100)),
  }),
  question({
    id: 'query-last-month-revenue',
    title: 'Faturamento do mês passado, e não do atual',
    scriptLine: '3',
    ask: 'quanto a loja faturou mês passado',
    check: (chat, { reply }) => chat.check('O total de setembro', mentionsReais(reply, 31_000)),
  }),
  question({
    id: 'query-best-customer',
    title: 'Quem mais comprou no mês, com o valor',
    scriptLine: '4',
    ask: 'quem foi o cliente q mais comprou esse mês?',
    check: (chat, { reply }) => {
      const first = /João|Joana|Maria/.exec(reply)?.[0]
      chat.check('O João vem primeiro', first === 'João')
      chat.check('O valor dele', mentionsReais(reply, 10_000))
    },
  }),
  question({
    id: 'query-best-selling-product',
    title: 'Produto que mais saiu no mês, com a quantidade',
    scriptLine: '4',
    ask: 'qual produto mais saiu esse mês e quantos foram',
    check: (chat, { reply }) => {
      chat.check('O café vem primeiro', /café|açúcar/i.exec(reply)?.[0].toLowerCase() === 'café')
      chat.check('Quantos saíram', /\b7\b|\bsete\b/i.test(reply))
    },
  }),
  question({
    id: 'query-customer-purchases',
    title: 'Quanto uma cliente comprou no mês, sem somar as outras',
    scriptLine: '6',
    ask: 'quanto a maria comprou aqui esse mês',
    check: (chat, { reply }) => chat.check('O total da Maria', mentionsReais(reply, 7_500)),
  }),
  question({
    id: 'query-customer-debt',
    title: 'Dívida no fiado com os centavos',
    scriptLine: '7',
    ask: 'qto o joão tá devendo no fiado',
    check: (chat, { reply }) => chat.check('O valor da dívida', mentionsReais(reply, 8_730)),
  }),
  question({
    id: 'query-payables-this-week',
    title: 'Conta que vence na semana, com fornecedor, valor e dia',
    scriptLine: '7',
    store: () =>
      withOpenPayable(criarLojaDeTeste(), {
        id: 'pag-1',
        supplier: 'Atacado Horizonte',
        description: 'Mercadoria',
        amountCents: 125_090,
      }),
    ask: 'tem conta pra pagar essa semana?',
    check: (chat, { reply }) => {
      chat.check('O fornecedor', /Horizonte/i.test(reply))
      chat.check('O valor', mentionsReais(reply, 125_090))
      chat.check('O dia', /\b0?9\b|sexta/i.test(reply))
    },
  }),
  question({
    id: 'query-who-owes',
    title: 'Quem está devendo, cada um com o seu valor',
    scriptLine: '7',
    store: () =>
      withOpenReceivables(
        criarLojaDeTeste({
          clientes: [cliente(), cliente({ id: 'cli-joao', name: 'João' })],
        }),
        {
          id: 'rec-maria',
          customerId: 'cli-maria',
          customerName: 'Maria',
          description: 'Fiado',
          amountCents: 12_000,
        },
        {
          id: 'rec-joao',
          customerId: 'cli-joao',
          customerName: 'João',
          description: 'Fiado',
          amountCents: 4_550,
        },
      ),
    ask: 'quem tá me devendo?',
    check: (chat, { reply }) => {
      chat.check('A dívida da Maria', /Maria/.test(reply) && mentionsReais(reply, 12_000))
      chat.check('A dívida do João', /João/.test(reply) && mentionsReais(reply, 4_550))
    },
  }),
  question({
    id: 'query-agenda-today',
    title: 'Agenda de hoje, com a hora no relógio da loja',
    scriptLine: '7',
    /* 17h em UTC, como a api devolve, são 14h em São Paulo. */
    store: () =>
      withAnswers(criarLojaDeTeste(), {
        listDayAppointments: async (_ctx, { day }) => {
          const isToday = day === '2026-10-06'
          return { day, appointments: isToday ? [DELIVERY] : [], isEmpty: !isToday }
        },
      }),
    ask: 'oq eu tenho marcado pra hj?',
    check: (chat, { reply }) => {
      chat.check('O compromisso', /entrega/i.test(reply))
      chat.check('A hora da loja', /\b14\b|\b14h|\b2 (?:horas )?da tarde/i.test(reply))
    },
  }),
  question({
    id: 'query-product-search',
    title: 'Busca com mais de um resultado mostra as opções',
    scriptLine: '7',
    store: () =>
      criarLojaDeTeste({
        produtos: [
          produto(),
          produto({ id: 'p-cha-preto', description: 'chá preto', salePriceCents: 890, stock: 4 }),
          produto({ id: 'p-cha-verde', description: 'chá verde', salePriceCents: 990, stock: 7 }),
        ],
      }),
    ask: 'quais chás eu tenho e qto custa cada',
    check: (chat, { reply }) => {
      chat.check('O chá preto e o preço', /preto/i.test(reply) && mentionsReais(reply, 890))
      chat.check('O chá verde e o preço', /verde/i.test(reply) && mentionsReais(reply, 990))
    },
  }),
]
