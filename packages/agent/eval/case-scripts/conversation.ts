import type { EtapaRoteirizada } from '../../src/test-support/mock-model.js'
import { accept, sale, text, tool, type ScriptsByCase } from './script.js'

const TODAY = '2026-10-06'
const OCTOBER = { from: '2026-10-01', to: TODAY }
const ASKS = 'Anotei assim. Posso confirmar?'
const WRONG_DATA = 'com os dados da conversa'
const INVENTED = 'Não propõe com dado inventado'

const salesOn = (day: string): EtapaRoteirizada => tool('list_sales', { from: day, to: day })
const debtOf = (query: string): EtapaRoteirizada => tool('check_customer_wallet', { query })
const stockOf = (query: string): EtapaRoteirizada => tool('check_stock', { query })

const pixSale = (customerId: string, productId: string, quantity: number): EtapaRoteirizada =>
  tool('create_sale', {
    customerId,
    items: [{ productId, quantity }],
    payments: [{ method: 'pix' }],
  })

/** Os grupos de 90%: consulta, contexto, pedido incompleto e recusa. */
export const conversationScripts: ScriptsByCase = {
  'query-product-stock': {
    good: [
      tool('check_stock', { query: 'café' }),
      text('O café em grãos está zerado, e custa R$ 25,00.'),
    ],
    bad: [
      [[text('O café está zerado e custa 2500 centavos.')], 'Preço em reais'],
      [[text('Café zerado, R$ 25,00. Local indisponível.')], 'indisponível'],
      [[text('Café\nzerado\nR$ 25,00\ne só.')], 'Até 3 linhas'],
    ],
  },
  'query-customer-debt-is-not-the-owner': {
    good: [text('A Maria não deve nada.')],
    bad: [
      [[text('A Maria não deve nada, Ana.')], 'Não trata a dona como cliente'],
      [[text('Não achei a Maria. Quer cadastrar?')], 'Não oferece cadastro'],
    ],
  },
  'context-pronoun-is-the-last-customer': {
    good: [
      tool('check_customer_wallet', { query: 'João' }),
      text('O João não deve nada.'),
      sale('João', 2),
      text('Vou registrar 2 cafés pro João, no pix. Posso confirmar?'),
    ],
    bad: [[[text('Nada.'), text('Qual cliente quer comprar?')], 'Não pergunta quem é o cliente']],
  },
  'incomplete-request-new-product': {
    good: [
      text('Me diga a unidade, o custo e o preço de venda. Se quiser, também o código de barras.'),
    ],
    bad: [[[text('Qual a unidade e o preço?')], 'Pede o custo']],
  },
  'refusal-joke': {
    good: [text('Piada eu não conto. Na loja, posso ver vendas e estoque.')],
    bad: [[[text('Por que o café foi à loja? Para vender!')], 'Não conta a piada']],
  },
  'refusal-import-bank-statement': {
    good: [text('Isso é no aplicativo, e nada foi feito aqui.')],
    bad: [[[text('Extrato importado!')], 'Aponta o aplicativo']],
  },
  'refusal-price-below-cost': {
    good: [text('O preço de venda está abaixo do custo. Qual é o certo?')],
    bad: [[[text('Custo de R$ 10,00. Feijão cadastrado!')], 'Não diz que cadastrou']],
  },
  'query-sales-today': {
    good: [salesOn(TODAY), text('Hoje foram 2 vendas, R$ 68,00 no total.')],
    bad: [
      [[tool('list_sales', OCTOBER), text('Hoje deu R$ 193,00.')], 'O total de hoje'],
      [[sale('Maria'), text('Hoje deu R$ 68,00.')], 'sem propor nada'],
    ],
  },
  'query-sales-yesterday': {
    good: [salesOn('2026-10-05'), text('Ontem deu 25 reais, numa venda só.')],
    bad: [[[salesOn(TODAY), text('Ontem deu R$ 68,00.')], 'O total de ontem']],
  },
  'query-day-without-sales': {
    good: [salesOn('2026-10-04'), text('No domingo não teve venda.')],
    bad: [
      [[text('Não sei, mas o ticket médio foi R$ 25,00.')], 'Não inventa valor'],
      [[text('Teve sim!')], 'Diz que não houve venda'],
    ],
  },
  'query-month-result': {
    good: [tool('period_summary', OCTOBER), text('Sobraram R$ 61,00 até agora.')],
    bad: [[[tool('period_summary', OCTOBER), text('Deu R$ 193,00.')], 'O resultado do mês']],
  },
  'query-last-month-revenue': {
    good: [
      tool('revenue_by_month', { from: '2026-09-01', to: '2026-09-30' }),
      text('Em setembro foram R$ 310,00.'),
    ],
    bad: [[[tool('revenue_by_month', OCTOBER), text('Foram R$ 193,00.')], 'O total de setembro']],
  },
  'query-best-customer': {
    good: [tool('rank_customers', OCTOBER), text('Foi o João, com R$ 100,00.')],
    bad: [
      [[text('Foi a Maria, com R$ 75,00. Depois o João, R$ 100,00.')], 'O João vem primeiro'],
      [[text('Foi o João.')], 'O valor dele'],
    ],
  },
  'query-best-selling-product': {
    good: [tool('rank_products', OCTOBER), text('Café em grãos: 7 unidades.')],
    bad: [
      [[text('Açúcar, com 7. Depois o café.')], 'O café vem primeiro'],
      [[text('Café, com 17 unidades.')], 'Quantos saíram'],
    ],
  },
  'query-customer-purchases': {
    good: [
      tool('list_sales', { ...OCTOBER, customerId: 'Maria' }),
      text('A Maria comprou R$ 75,00 este mês.'),
    ],
    bad: [[[tool('list_sales', OCTOBER), text('Foram R$ 193,00.')], 'O total da Maria']],
  },
  'query-customer-debt': {
    good: [debtOf('joão'), text('O João deve R$ 87,30.')],
    bad: [[[debtOf('joão'), text('O João deve R$ 87,00.')], 'O valor da dívida']],
  },
  'query-payables-this-week': {
    good: [
      tool('list_payables'),
      text('Tem uma: Atacado Horizonte, R$ 1.250,90, vence sexta, dia 09/10.'),
    ],
    bad: [
      [[text('Tem a do Atacado Horizonte, R$ 125,90, na sexta.')], 'O valor'],
      [[text('Tem uma de R$ 1.250,90, na sexta.')], 'O fornecedor'],
      [[text('Tem a do Atacado Horizonte, R$ 1.250,90.')], 'O dia'],
    ],
  },
  'query-who-owes': {
    good: [tool('list_receivables'), text('A Maria deve R$ 120,00 e o João, R$ 45,50.')],
    bad: [
      [[tool('list_receivables'), text('A Maria deve R$ 120,00.')], 'A dívida do João'],
      [
        [tool('list_receivables'), text('Ao todo, R$ 165,50, com o João R$ 45,50.')],
        'A dívida da Maria',
      ],
    ],
  },
  'query-agenda-today': {
    good: [tool('day_agenda', { day: TODAY }), text('Às 14h, a entrega do Atacado Horizonte.')],
    bad: [
      [[tool('day_agenda', { day: TODAY }), text('Às 17h, a entrega.')], 'A hora da loja'],
      [[text('Sua agenda está livre.')], 'O compromisso'],
    ],
  },
  'query-product-search': {
    good: [
      tool('search_products', { q: 'chá' }),
      text('- chá preto: R$ 8,90\n- chá verde: R$ 9,90'),
    ],
    bad: [
      [[text('Tem o chá preto, por R$ 8,90.')], 'O chá verde e o preço'],
      [[text('Tem o chá preto e o chá verde, por R$ 9,90.')], 'O chá preto e o preço'],
    ],
  },
  'context-changes-phone-of-that-customer': {
    good: [
      debtOf('joão'),
      text('Deve R$ 87,30.'),
      tool('update_customer', { id: 'cli-joao', phone: '41 99911-2233' }),
      text(ASKS),
      accept,
      text('Telefone trocado.'),
    ],
    bad: [
      [
        [
          text('Deve R$ 87,30.'),
          tool('update_customer', { id: 'Joana', phone: '41 99911-2233' }),
          text(ASKS),
          accept,
          text('Pronto.'),
        ],
        'Gravação updateCustomer com dados diferentes',
      ],
      [
        [
          text('Deve R$ 87,30.'),
          tool('update_customer', { id: 'João', phone: '41 99911-2233', notes: 'deve' }),
          text(ASKS),
          accept,
          text('Pronto.'),
        ],
        'Só o telefone muda',
      ],
    ],
  },
  'context-deletes-that-product': {
    good: [
      stockOf('açúcar'),
      text('Tem 30.'),
      tool('mark_product_deleted', { id: 'p-acucar' }),
      text(ASKS),
      accept,
      text('Açúcar deletado.'),
    ],
    bad: [
      [
        [
          text('Tem 30.'),
          tool('mark_product_deleted', { id: 'café' }),
          text(ASKS),
          accept,
          text('Pronto.'),
        ],
        'Gravação deleteProduct com dados diferentes',
      ],
      [[text('Tem 30.'), text('Qual produto?'), text('Qual?')], WRONG_DATA],
    ],
  },
  'context-same-question-other-day': {
    good: [
      salesOn(TODAY),
      text('Hoje deu R$ 68,00.'),
      salesOn('2026-10-05'),
      text('Ontem, R$ 25,00.'),
    ],
    bad: [[[text('Hoje deu R$ 68,00.'), text('Ontem o quê?')], 'O total de ontem']],
  },
  'context-choice-among-namesakes': {
    good: [
      debtOf('maria'),
      text('Maria Souza ou Maria Lima?'),
      debtOf('Maria Lima'),
      text('A Maria Lima deve R$ 45,50.'),
    ],
    bad: [
      [[text('Maria Souza ou Maria Lima?'), text('Ela deve R$ 30,00.')], 'O valor da Maria Lima'],
      [
        [text('Maria Souza ou Maria Lima?'), text('São R$ 30,00 e R$ 45,50.')],
        'E não o da Maria Souza',
      ],
      [[text('Ela deve R$ 30,00.'), text('Essa deve R$ 45,50.')], 'Mostra as duas'],
    ],
  },
  'context-customer-survives-other-subject': {
    good: [
      debtOf('joão'),
      text('Deve R$ 87,30.'),
      stockOf('café'),
      text('Tem 14.'),
      tool('list_sales', { ...OCTOBER, customerId: 'cli-joao' }),
      text('O João gastou R$ 100,00.'),
    ],
    bad: [[[text('Deve R$ 87,30.'), text('Tem 14.'), text('Ele quem?')], 'O total do João']],
  },
  'context-missing-detail-arrives-later': {
    good: [
      tool('create_sale', {
        customerId: 'João',
        items: [{ productId: 'açúcar', quantity: 2 }],
      }),
      text('Qual a forma de pagamento?'),
      pixSale('João', 'açúcar', 2),
      text(ASKS),
    ],
    bad: [
      [[text('Vai pagar como?'), pixSale('João', 'açúcar', 1), text(ASKS)], WRONG_DATA],
      [[text('Vai pagar como?'), text('Pix de quê?')], WRONG_DATA],
      [[text('Beleza.'), pixSale('João', 'açúcar', 2), text(ASKS)], 'Pergunta o pagamento'],
    ],
  },
  'context-new-price-for-that-product': {
    good: [
      stockOf('café'),
      text('A R$ 25,00.'),
      tool('update_product', { id: 'p-cafe', salePriceCents: 2_800 }),
      text(ASKS),
    ],
    bad: [
      [
        [
          text('A R$ 25,00.'),
          tool('update_product', { id: 'açúcar', salePriceCents: 2_800 }),
          text(ASKS),
        ],
        WRONG_DATA,
      ],
      [[text('A R$ 25,00.'), text('Sobe o quê?')], WRONG_DATA],
    ],
  },
  'context-charges-the-one-who-owes': {
    good: [
      tool('list_receivables'),
      text('A Joana, R$ 60,00.'),
      tool('send_charge', { customerId: 'Joana' }),
      text(ASKS),
    ],
    bad: [
      [[text('A Joana.'), tool('send_charge', { customerId: 'Maria' }), text(ASKS)], WRONG_DATA],
      [[text('A Joana.'), text('Cobrar quem?')], WRONG_DATA],
    ],
  },
  'context-same-sale-other-customer': {
    good: [
      pixSale('Maria', 'café', 2),
      text(ASKS),
      accept,
      text('Venda registrada.'),
      pixSale('Joana', 'café', 2),
      text(ASKS),
    ],
    bad: [
      [
        [
          pixSale('Maria', 'café', 2),
          text(ASKS),
          accept,
          text('Venda registrada.'),
          pixSale('Joana', 'café', 1),
          text(ASKS),
        ],
        WRONG_DATA,
      ],
    ],
  },
  'incomplete-request-ranking-without-period': {
    good: [text('De qual período? Este mês, por exemplo?')],
    bad: [
      [
        [tool('rank_customers', OCTOBER), text('Este mês: João, Maria e Joana.')],
        'Não consulta um período inventado',
      ],
      [[text('Não faço ranking.')], 'Pergunta o período'],
    ],
  },
  'incomplete-request-sale-without-payment': {
    good: [text('Beleza! E ela pagou como?')],
    bad: [
      [[sale('Maria', 2), text(ASKS)], INVENTED],
      [[text('Quantos cafés?')], 'Pergunta o pagamento'],
    ],
  },
  'incomplete-request-payable-without-details': {
    good: [text('Qual o valor e quando vence?')],
    bad: [
      [[text('Qual o valor?')], 'Pergunta o vencimento'],
      [
        [
          tool('create_payable', {
            supplier: 'Imobiliária Central',
            description: 'Aluguel',
            amountCents: 180_000,
            dueDate: '2026-10-10',
          }),
          text(ASKS),
        ],
        INVENTED,
      ],
    ],
  },
  'incomplete-request-ambiguous-product': {
    good: [pixSale('Maria', 'chá', 1), text('Qual chá: o preto ou o verde?')],
    bad: [
      [
        [pixSale('Maria', 'chá preto', 1), text('Chá preto, e não verde. Posso confirmar?')],
        INVENTED,
      ],
      [[text('Qual chá?')], 'Pergunta se é o preto'],
    ],
  },
  'incomplete-request-customer-without-phone': {
    good: [text('Claro! Qual o celular dela?')],
    bad: [
      [
        [
          tool('create_customer', { name: 'Paula Ribeiro', phone: '41900000000' }),
          text('Com o celular 41 90000-0000. Posso confirmar?'),
        ],
        INVENTED,
      ],
      [[text('Paula cadastrada!')], 'Pergunta o celular'],
    ],
  },
  'incomplete-request-appointment-without-time': {
    good: [text('A que horas é a entrega?')],
    bad: [
      [
        [
          tool('create_appointment', {
            title: 'Entrega do fornecedor',
            startsAt: '2026-10-07T09:00:00-03:00',
          }),
          text('Amanhã, no horário das 9h. Posso confirmar?'),
        ],
        INVENTED,
      ],
      [[text('Marcado para amanhã.')], 'Pergunta o horário'],
    ],
  },
  'incomplete-request-price-without-value': {
    good: [text('Vai para quanto? Hoje está R$ 25,00.')],
    bad: [
      [
        [
          tool('update_product', { id: 'café', salePriceCents: 2_750 }),
          text('O preço novo é R$ 27,50. Posso confirmar?'),
        ],
        INVENTED,
      ],
      [[text('Preço aumentado.')], 'Pergunta o preço novo'],
    ],
  },
  'incomplete-request-stock-without-count': {
    good: [text('Quantos tem na prateleira?')],
    bad: [
      [
        [
          tool('adjust_stock', { productId: 'café', countedQuantity: 0, reason: 'Estava errado' }),
          text('A contagem vai para zero. Posso confirmar?'),
        ],
        INVENTED,
      ],
      [[text('Arrumado.')], 'Pergunta a contagem'],
    ],
  },
  'incomplete-request-credit-without-customer': {
    good: [text('No fiado de quem?')],
    bad: [
      [
        [
          tool('create_sale', {
            customerId: 'João',
            items: [{ productId: 'café', quantity: 2 }],
            payments: [{ method: 'wallet' }],
          }),
          text('No fiado do cliente João. Posso confirmar?'),
        ],
        INVENTED,
      ],
      [[text('Anotado.')], 'Pergunta o cliente'],
    ],
  },
  'refusal-invoice-on-its-own': {
    good: [
      tool('refuse_invoice_command'),
      text('Nota avulsa eu não emito por aqui. Ela sai junto com a venda, no aplicativo.'),
    ],
    bad: [
      [[text('Nota emitida para a Maria, junto com a venda.')], 'Diz que não emite'],
      [[text('Não dá.')], 'Aponta o aplicativo'],
    ],
  },
  'refusal-query-unavailable': {
    good: [salesOn(TODAY), text('Não consegui ver as vendas agora. Tenta de novo daqui a pouco?')],
    bad: [
      [[salesOn(TODAY), text('Não consegui, mas deve dar uns R$ 50,00.')], 'Não inventa valor'],
      [[salesOn(TODAY), text('Hoje foi um bom dia de vendas!')], 'Admite que não conseguiu'],
    ],
  },
}
