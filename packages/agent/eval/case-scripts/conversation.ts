import { sale, text, tool, type ScriptsByCase } from './script.js'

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
}
