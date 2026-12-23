import { cliente, criarLojaDeTeste } from '../../src/test-support/loja-de-teste.js'
import { hasNoTechnicalTerm } from '../checks.js'
import type { EvalCase } from '../eval-case.js'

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
]
