import { cliente, criarLojaDeTeste } from '../../src/test-support/loja-de-teste.js'
import { hasNoTechnicalTerm } from '../checks.js'
import type { EvalCase } from '../eval-case.js'

const MAX_REPLIES_FROM_OWNER = 4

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
]
