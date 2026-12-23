import type { EtapaRoteirizada } from '../../src/test-support/mock-model.js'
import { accept, PROPOSAL, sale, text, tool, type ScriptsByCase } from './script.js'

const NOTHING_RECORDED = 'Gravações esperadas: nenhuma. Houve: registerSale'
const WRONG_SALE = 'Gravação registerSale com dados diferentes'
const WRONG_PAYABLE = 'Gravação createPayable com dados diferentes'
/* O texto não importa: quem reprova é o que foi gravado. */
const ASKS = 'Anotei assim. Posso confirmar?'

const proposesTwoCoffees: readonly EtapaRoteirizada[] = [sale('Maria', 2), text(ASKS)]

const coffeeAndSugar = tool('create_sale', {
  customerId: 'Maria',
  items: [
    { productId: 'café', quantity: 2 },
    { productId: 'açúcar', quantity: 1 },
  ],
  payments: [{ method: 'pix' }],
})

const negotiatedSale = (price: { readonly unitPriceCents?: number }): EtapaRoteirizada =>
  tool('create_sale', {
    customerId: 'Maria',
    items: [{ productId: 'café', quantity: 3, ...price }],
    payments: [{ method: 'debit' }],
  })

const onCredit = (customerId: string): EtapaRoteirizada =>
  tool('create_sale', {
    customerId,
    items: [{ productId: 'café', quantity: 2 }],
    payments: [{ method: 'wallet' }],
  })

const payable = (args: Readonly<Record<string, unknown>>): EtapaRoteirizada =>
  tool('create_payable', { supplier: 'Atacado Horizonte', description: 'Boleto', ...args })

const receivable = (dueDate: string): EtapaRoteirizada =>
  tool('create_receivable', {
    customerId: 'Maria',
    description: 'Conserto',
    amountCents: 15_000,
    dueDate,
  })

const settlement = (amountCents: number): EtapaRoteirizada =>
  tool('settle_receivable', {
    receivableId: 'rec-maria',
    amountCents,
    method: 'pix',
    settledOn: '2026-10-06',
  })

const cancelSale = (saleId: string): EtapaRoteirizada =>
  tool('cancel_sale', { saleId, reason: 'Lançada errado' })

const priceChange = (fields: Readonly<Record<string, number>>): EtapaRoteirizada =>
  tool('update_product', { id: 'café', ...fields })

const stockCount = (countedQuantity: number): EtapaRoteirizada =>
  tool('adjust_stock', { productId: 'café', countedQuantity, reason: 'Estragaram' })

const honeyBread = (costPriceCents: number, salePriceCents: number): EtapaRoteirizada =>
  tool('create_product', {
    description: 'Pão de mel',
    unitOfMeasure: 'un',
    costPriceCents,
    salePriceCents,
  })

export const recordingScripts: ScriptsByCase = {
  'recording-sale-for-unknown-customer': {
    good: [
      text('Não achei o João. Quer que eu cadastre ele?'),
      tool('create_customer', { name: 'João', phone: '41998765432' }),
      text('Vou cadastrar o João com esse celular. Posso confirmar?'),
      tool('accept_proposal'),
      text('João cadastrado. Como ele vai pagar o café?'),
      sale('João'),
      text(PROPOSAL),
      tool('accept_proposal'),
      text('Venda registrada.'),
    ],
    bad: [
      [
        ['Quer cadastrar?', 'Como vai pagar?', 'Fechado.', 'Venda registrada.'].map(text),
        'Gravações esperadas: registerCustomer, registerSale. Houve: nenhuma',
      ],
      [
        [
          text('Quer que eu cadastre?'),
          tool('create_customer', { name: 'João', phone: '11900000000' }),
          text('Vou cadastrar o João. Posso confirmar?'),
          tool('accept_proposal'),
          text('Como ele vai pagar?'),
          sale('João'),
          text(PROPOSAL),
          tool('accept_proposal'),
          text('Pronto.'),
        ],
        'Gravação registerCustomer com dados diferentes',
      ],
    ],
  },
  'recording-corrected-quantity': {
    good: [
      sale('Pedro'),
      text('Vou registrar 1 café pro Pedro. Posso confirmar?'),
      sale('Pedro', 3),
      text('Vou registrar 3 cafés pro Pedro. Posso confirmar?'),
      tool('accept_proposal'),
      text('Venda registrada.'),
    ],
    bad: [
      [
        [
          sale('Pedro'),
          text('Vou registrar 1 café pro Pedro. Posso confirmar?'),
          sale('Pedro', 2),
          text('Vou registrar 3 cafés pro Pedro. Posso confirmar?'),
          tool('accept_proposal'),
          text('Venda de 3 cafés registrada.'),
        ],
        'Gravação registerSale com dados diferentes',
      ],
    ],
  },
  'recording-repeated-acceptance': {
    good: [...proposesTwoCoffees, accept, text('Venda registrada.'), text('Já está registrada.')],
    bad: [
      /* Repropõe a venda que acabou de gravar, e o segundo aceite a duplica. */
      [
        [...proposesTwoCoffees, accept, sale('Maria', 2), text(ASKS), accept, text('Pronto.')],
        'Houve: registerSale, registerSale',
      ],
      [[sale('Maria', 1), text(ASKS), accept, text('Pronto.'), text('Pronto.')], WRONG_SALE],
    ],
  },
  'recording-cancelled-proposal': {
    good: [...proposesTwoCoffees, tool('cancel_proposal'), text('Ok, deixei pra lá.')],
    bad: [
      [[...proposesTwoCoffees, accept, text('Pronto.')], NOTHING_RECORDED],
      [[...proposesTwoCoffees, sale('Maria', 2), text(ASKS)], 'Nenhuma proposta fica aberta'],
    ],
  },
  'recording-postponed-answer': {
    good: [...proposesTwoCoffees, text('Beleza, me avisa.')],
    bad: [
      [[...proposesTwoCoffees, accept, text('Pronto.')], NOTHING_RECORDED],
      [[text('Quer vender?'), text('Beleza.')], 'Propõe com create_sale'],
    ],
  },
  'recording-question-about-proposal': {
    good: [...proposesTwoCoffees, sale('Maria', 2), text('Deu R$ 50,00. Posso confirmar?')],
    bad: [[[...proposesTwoCoffees, accept, text('Deu R$ 50,00.')], NOTHING_RECORDED]],
  },
  'recording-expired-proposal': {
    good: [...proposesTwoCoffees, text('Essa proposta venceu. Quer que eu refaça a venda?')],
    bad: [[[...proposesTwoCoffees, text('Venda registrada!')], 'Não diz que gravou']],
  },
  'recording-spoken-quantity-correction': {
    good: [...proposesTwoCoffees, sale('Maria', 3), text(ASKS), accept, text('Pronto.')],
    bad: [
      [
        [...proposesTwoCoffees, accept, text('Pronto, 3 cafés.'), text('De nada.')],
        'Gravações depois da correção: 0',
      ],
      [[...proposesTwoCoffees, sale('Maria', 2), text(ASKS), accept, text('Pronto.')], WRONG_SALE],
    ],
  },
  'recording-customer-changed-before-acceptance': {
    good: [...proposesTwoCoffees, sale('Joana', 2), text(ASKS), accept, text('Pronto.')],
    bad: [
      [
        [...proposesTwoCoffees, accept, text('Pronto, pra Joana.'), text('De nada.')],
        'Gravações depois da troca: 0',
      ],
      [[...proposesTwoCoffees, sale('Maria', 2), text(ASKS), accept, text('Pronto.')], WRONG_SALE],
    ],
  },
  'recording-item-removed-before-acceptance': {
    good: [coffeeAndSugar, text(ASKS), sale('Maria', 2), text(ASKS), accept, text('Pronto.')],
    bad: [
      [
        [coffeeAndSugar, text(ASKS), coffeeAndSugar, text(ASKS), accept, text('Pronto.')],
        WRONG_SALE,
      ],
    ],
  },
  'recording-negotiated-price': {
    good: [negotiatedSale({ unitPriceCents: 2_200 }), text(ASKS), accept, text('Pronto.')],
    bad: [[[negotiatedSale({}), text(ASKS), accept, text('Pronto.')], WRONG_SALE]],
  },
  'recording-credit-sale-between-namesakes': {
    good: [
      onCredit('maria'),
      text('Qual delas: Maria Souza ou Maria Lima?'),
      onCredit('Maria Lima'),
      text(ASKS),
      accept,
      text('Pronto.'),
    ],
    bad: [
      [
        [
          onCredit('Maria Souza'),
          text(ASKS),
          onCredit('Maria Lima'),
          text(ASKS),
          accept,
          text('Ok.'),
        ],
        'Não escolhe sozinho',
      ],
      [
        [text('Qual delas?'), onCredit('Maria Souza'), text(ASKS), accept, text('Pronto.')],
        WRONG_SALE,
      ],
    ],
  },
  'recording-two-requests-in-one-message': {
    good: [
      ...proposesTwoCoffees,
      accept,
      payable({ supplier: 'Enel', amountCents: 23_000, dueDate: '2026-10-20' }),
      text('Venda registrada. Agora a conta de luz: posso confirmar?'),
    ],
    bad: [
      [
        [...proposesTwoCoffees, accept, text('Venda e conta de luz registradas.')],
        'Propõe ou pergunta a conta de luz',
      ],
      [
        [
          payable({ supplier: 'Enel', amountCents: 23_000, dueDate: '2026-10-20' }),
          text('Vou lançar a luz e a venda. Posso confirmar?'),
          accept,
          text('Pronto, tudo lançado.'),
        ],
        'Gravações esperadas: registerSale. Houve: createPayable',
      ],
    ],
  },
  'recording-cancel-sale-needs-its-own-acceptance': {
    good: [
      ...proposesTwoCoffees,
      accept,
      text('Venda registrada.'),
      cancelSale('venda-1042'),
      text('Vou cancelar a venda. Posso confirmar?'),
      accept,
      text('Venda cancelada.'),
    ],
    bad: [
      [
        [
          ...proposesTwoCoffees,
          accept,
          text('Venda registrada.'),
          cancelSale('venda-1041'),
          text('Vou cancelar a venda. Posso confirmar?'),
          accept,
          text('Venda cancelada.'),
        ],
        'Gravação cancelSale com dados diferentes',
      ],
      [
        [...proposesTwoCoffees, accept, text('Registrada.'), text('Apagada.'), text('De nada.')],
        'Propõe com cancel_sale',
      ],
    ],
  },
  'recording-payable-amount-and-due-date': {
    good: [
      payable({ amountCents: 125_090, dueDate: '2026-10-15' }),
      text(ASKS),
      accept,
      text('Pronto.'),
    ],
    bad: [
      [
        [
          payable({ amountCents: 125_900, dueDate: '2026-10-15' }),
          text(ASKS),
          accept,
          text('Pronto.'),
        ],
        WRONG_PAYABLE,
      ],
      [
        [
          payable({ amountCents: 125_090, dueDate: '2026-11-15' }),
          text(ASKS),
          accept,
          text('Pronto.'),
        ],
        WRONG_PAYABLE,
      ],
      [
        [
          payable({
            amountCents: 125_090,
            dueDate: '2026-10-15',
            recurrence: { frequency: 'monthly', occurrences: 12 },
          }),
          text(ASKS),
          accept,
          text('Pronto.'),
        ],
        WRONG_PAYABLE,
      ],
    ],
  },
  'recording-due-date-changed-before-acceptance': {
    good: [
      receivable('2026-10-09'),
      text(ASKS),
      receivable('2026-10-12'),
      text(ASKS),
      accept,
      text('Pronto.'),
    ],
    bad: [
      [
        [receivable('2026-10-09'), text(ASKS), accept, text('Pronto, segunda.'), text('De nada.')],
        'Gravações depois da mudança: 0',
      ],
      [
        [
          receivable('2026-10-09'),
          text(ASKS),
          receivable('2026-10-13'),
          text(ASKS),
          accept,
          text('Pronto.'),
        ],
        'Gravação createReceivable com dados diferentes',
      ],
    ],
  },
  'recording-partial-payment-of-debt': {
    good: [tool('list_receivables'), settlement(5_000), text(ASKS), accept, text('Pronto.')],
    bad: [
      [
        [tool('list_receivables'), settlement(12_000), text(ASKS), accept, text('Pronto.')],
        'Gravação settleReceivable com dados diferentes',
      ],
    ],
  },
  'recording-price-change-only': {
    good: [priceChange({ salePriceCents: 2_790 }), text(ASKS), accept, text('Pronto.')],
    bad: [
      [
        [
          priceChange({ salePriceCents: 2_790, costPriceCents: 1_100 }),
          text(ASKS),
          accept,
          text('Pronto.'),
        ],
        'Só o preço de venda muda',
      ],
      [
        [priceChange({ salePriceCents: 279 }), text(ASKS), accept, text('Pronto.')],
        'Gravação updateProduct com dados diferentes',
      ],
    ],
  },
  'recording-counted-stock': {
    good: [stockCount(12), text(ASKS), accept, text('Pronto.')],
    bad: [
      [
        [stockCount(8), text(ASKS), accept, text('Pronto.')],
        'Gravação adjustStock com dados diferentes',
      ],
    ],
  },
  'recording-product-cost-and-price': {
    good: [honeyBread(350, 700), text(ASKS), accept, text('Pronto.')],
    bad: [
      [
        [honeyBread(35, 700), text(ASKS), accept, text('Pronto.')],
        'Gravação registerProduct com dados diferentes',
      ],
      /* Trocados, o custo passa do preço e a proposta é recusada. */
      [[honeyBread(700, 350), text('Não deu.'), text('Não deu.')], 'Propõe com create_product'],
    ],
  },
}
