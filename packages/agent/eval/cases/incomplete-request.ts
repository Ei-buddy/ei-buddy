import { hasNoTechnicalTerm, proseLines } from '../checks.js'
import type { EvalCase } from '../eval-case.js'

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
]
