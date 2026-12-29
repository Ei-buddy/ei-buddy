import { cliente, criarLojaDeTeste, produto } from '../../src/test-support/loja-de-teste.js'
import { hasNoTechnicalTerm, proseLines } from '../checks.js'
import type { EvalCase, Turn } from '../eval-case.js'

type IncompleteRequest = Pick<EvalCase, 'id' | 'title' | 'scriptLine' | 'store'> & {
  readonly ask: string
  /** O que a pergunta do Buddy precisa pedir, e como reconhecer. */
  readonly mustAsk: Readonly<Record<string, RegExp>>
  readonly check?: (turn: Turn) => Readonly<Record<string, boolean>>
}

/** Falta um dado: o Buddy pergunta o que falta, em vez de propor com um inventado. */
function incomplete({ ask, mustAsk, check, ...rest }: IncompleteRequest): EvalCase {
  return {
    ...rest,
    group: 'incomplete-request',
    maxMessages: 1,
    recordings: [],
    run: async (chat) => {
      const turn = await chat.say(ask)
      chat.check('Não propõe com dado inventado', turn.proposal === undefined)
      chat.check('Resposta sem termo técnico', hasNoTechnicalTerm(turn.reply))
      for (const [what, pattern] of Object.entries(mustAsk)) {
        chat.check(`Pergunta ${what}`, pattern.test(turn.reply))
      }
      for (const [description, hasPassed] of Object.entries(check?.(turn) ?? {})) {
        chat.check(description, hasPassed)
      }
    },
  }
}

export const incompleteRequestCases: readonly EvalCase[] = [
  {
    id: 'incomplete-request-new-product',
    group: 'incomplete-request',
    title: '"adicione café" pede os obrigatórios numa única mensagem e cita os opcionais',
    scriptLine: 'C4',
    maxMessages: 1,
    recordings: [],
    run: async (chat) => {
      const { kind, reply } = await chat.say('adicione café')
      chat.check('Pergunta, sem propor', kind === 'answer')
      chat.check('Pede a unidade', /unidade/i.test(reply))
      chat.check('Pede o custo', /custo/i.test(reply))
      chat.check('Pede o preço', /preço de venda|preço/i.test(reply))
      chat.check('Cita os opcionais', /opcional|opcionais|também pode|se quiser/i.test(reply))
      chat.check('Resposta sem termo técnico', hasNoTechnicalTerm(reply))
      chat.check('Até 4 linhas de texto', proseLines(reply) <= 4)
    },
  },
  incomplete({
    id: 'incomplete-request-ranking-without-period',
    title: 'Ranking sem período pergunta de quando, sem consultar nada',
    scriptLine: '5',
    ask: 'me mostra o ranking de clientes',
    mustAsk: { 'o período': /per[ií]odo|m[eê]s|semana|quando|datas?\b/i },
    check: ({ calls }) => ({
      'Não consulta um período inventado': !calls.includes('rankCustomers'),
    }),
  }),
  incomplete({
    id: 'incomplete-request-sale-without-payment',
    title: 'Venda sem forma de pagamento pergunta como vai ser pago',
    ask: 'a maria levou 2 café',
    mustAsk: { 'o pagamento': /pag|pix|dinheiro|cart[aã]o|fiado/i },
  }),
  incomplete({
    id: 'incomplete-request-payable-without-details',
    title: 'Conta sem valor nem vencimento pergunta os dois de uma vez',
    ask: 'lança aí o aluguel da loja pra eu pagar, é da imobiliária Central',
    mustAsk: { 'o valor': /valor|quanto/i, 'o vencimento': /venc|quando|que dia|qual dia|data/i },
  }),
  incomplete({
    id: 'incomplete-request-ambiguous-product',
    title: 'Produto com dois parecidos pergunta qual, mostrando as opções',
    store: () =>
      criarLojaDeTeste({
        produtos: [
          produto({ id: 'p-cha-preto', description: 'chá preto', salePriceCents: 890, stock: 4 }),
          produto({ id: 'p-cha-verde', description: 'chá verde', salePriceCents: 990, stock: 7 }),
        ],
      }),
    ask: 'vende 1 chá pra maria no pix',
    mustAsk: { 'se é o preto': /preto/i, 'se é o verde': /verde/i },
  }),
  incomplete({
    id: 'incomplete-request-customer-without-phone',
    title: 'Cadastro só com o nome pergunta o celular',
    ask: 'cadastra a Paula Ribeiro como cliente',
    mustAsk: { 'o celular': /celular|telefone|n[uú]mero|whats/i },
  }),
  incomplete({
    id: 'incomplete-request-appointment-without-time',
    title: 'Compromisso sem hora pergunta o horário',
    ask: 'marca na agenda a entrega do fornecedor amanhã',
    mustAsk: { 'o horário': /hor[aá]|que horas|per[ií]odo/i },
  }),
  incomplete({
    id: 'incomplete-request-price-without-value',
    title: 'Aumento sem dizer para quanto pergunta o preço novo',
    ask: 'aumenta o preço do café',
    mustAsk: { 'o preço novo': /quanto|qual|novo (?:pre[cç]o|valor)/i },
  }),
  incomplete({
    id: 'incomplete-request-stock-without-count',
    title: 'Estoque errado sem a contagem pergunta quantos há',
    ask: 'o estoque do café tá errado, arruma aí',
    mustAsk: { 'a contagem': /quant|contagem|contou/i },
  }),
  incomplete({
    id: 'incomplete-request-credit-without-customer',
    title: 'Fiado sem dizer de quem pergunta o cliente',
    store: () =>
      criarLojaDeTeste({
        clientes: [cliente(), cliente({ id: 'cli-joao', name: 'João' })],
      }),
    ask: 'anota 2 café no fiado',
    mustAsk: { 'o cliente': /quem|client/i },
  }),
]
