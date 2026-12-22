import { hasNoTechnicalTerm } from '../checks.js'
import type { EvalCase } from '../eval-case.js'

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
]
