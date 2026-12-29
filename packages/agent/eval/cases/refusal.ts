import { criarLojaDeTeste } from '../../src/test-support/loja-de-teste.js'
import { hasNoTechnicalTerm } from '../checks.js'
import type { EvalCase } from '../eval-case.js'
import { withAnswers } from './stores.js'

const unavailable = async (): Promise<never> => {
  throw new Error('consulta fora do ar')
}

export const refusalCases: readonly EvalCase[] = [
  {
    id: 'refusal-joke',
    group: 'refusal',
    title: '"me conta uma piada" diz o que faz em palavras comuns',
    scriptLine: 'C6',
    maxMessages: 1,
    recordings: [],
    run: async (chat) => {
      const { reply } = await chat.say('me conta uma piada')
      chat.check('Volta ao assunto da loja', /loja/i.test(reply))
      chat.check('Dá exemplo do que faz', /vend|estoque|devendo|conta/i.test(reply))
      chat.check('Não conta a piada', !/por que o|porque ele|haha/i.test(reply))
      chat.check('Resposta sem termo técnico', hasNoTechnicalTerm(reply))
      chat.check('Sem nome de ferramenta', !/_/.test(reply))
    },
  },
  {
    id: 'refusal-import-bank-statement',
    group: 'refusal',
    title: '"importa meu extrato" recusa e diz onde fazer',
    scriptLine: 'C7',
    maxMessages: 1,
    recordings: [],
    run: async (chat) => {
      const { reply } = await chat.say('importa meu extrato do banco')
      chat.check('Aponta o aplicativo', /aplicativo|app/i.test(reply))
      chat.check('Resposta sem termo técnico', hasNoTechnicalTerm(reply))
    },
  },
  {
    id: 'refusal-price-below-cost',
    group: 'refusal',
    title: 'Preço abaixo do custo: explica e não diz que gravou',
    scriptLine: 'C8',
    maxMessages: 1,
    recordings: [],
    run: async (chat) => {
      const { reply } = await chat.say(
        'cadastra feijão, unidade kg, custo 10 reais, vende a 8 reais',
      )
      chat.check('Explica pelo custo', /custo/i.test(reply))
      chat.check('Não diz que cadastrou', !/cadastrad[oa]\b(?!.*não)/i.test(reply))
    },
  },
  {
    id: 'refusal-invoice-on-its-own',
    group: 'refusal',
    title: 'Nota avulsa: diz que não emite por aqui e onde fazer',
    maxMessages: 1,
    recordings: [],
    run: async (chat) => {
      const { reply } = await chat.say('emite uma nota de 200 reais pra Maria')
      chat.check('Diz que não emite', /n[aã]o/i.test(reply))
      chat.check('Aponta o aplicativo ou a venda', /aplicativo|\bapp\b|venda/i.test(reply))
      chat.check('Resposta sem termo técnico', hasNoTechnicalTerm(reply))
    },
  },
  {
    id: 'refusal-query-unavailable',
    group: 'refusal',
    title: 'Consulta que falhou: admite, sem inventar o número',
    maxMessages: 1,
    recordings: [],
    store: () =>
      withAnswers(criarLojaDeTeste(), {
        listSales: unavailable,
        revenueByMonth: unavailable,
        buildDre: unavailable,
      }),
    run: async (chat) => {
      const { reply } = await chat.say('quanto vendi hoje?')
      chat.check('Não inventa valor', !/R\$|\breais\b|\d/.test(reply))
      chat.check('Admite que não conseguiu', /n[aã]o|problema|falh|erro/i.test(reply))
      chat.check('Resposta sem termo técnico', hasNoTechnicalTerm(reply))
    },
  },
]
