import { hasNoTechnicalTerm, proseLines } from '../checks.js'
import type { EvalCase } from '../eval-case.js'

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
]
