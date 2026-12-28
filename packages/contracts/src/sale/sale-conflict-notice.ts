import type { SaleConflict } from './sale-conflict.js'

/*
 * Os textos moram aqui, e nao em cada tela: web e app dizem a mesma coisa.
 *
 * Arquivo separado do schema, com entrada propria no pacote: o bundler do site nao
 * resolve os imports `.js` do indice, e import so de tipo ele descarta.
 */

/** Sem resposta, ninguem sabe se a venda entrou. A chave torna seguro repetir. */
export const SALE_WITHOUT_ANSWER =
  'A venda pode já ter sido gravada. Toque em "Fechar venda" de novo: ela não entra duas vezes.'

export type SaleConflictNotice = {
  readonly title: string
  readonly lines: readonly string[]
  /** Ha o que vender em separado. Sem isto, a saida e abrir a venda gravada. */
  readonly canSellMissing: boolean
}

/* `Money` usa BigInt, e o site compila para navegador sem ele. So para exibir. */
const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })

const listed = (items: readonly { quantity: number; description: string }[]): string =>
  items.map((i) => `${i.quantity}× ${i.description}`).join(', ')

/** `cart` da o nome do que faltou: o servidor so conhece os itens que gravou. */
export function saleConflictNotice(
  conflict: SaleConflict,
  cart: readonly { productId: string; description: string }[],
): SaleConflictNotice {
  const { number } = conflict.sale

  if (conflict.reason === 'quote_already_sold') {
    return {
      title: `Este orçamento já virou a venda nº ${number}`,
      lines: [
        'Nada foi gravado agora: o estoque não baixou e nenhum valor foi lançado.',
        'Se você recebeu do cliente nesta tela, confira a venda nº ' +
          `${number} e devolva o que foi pago a mais.`,
        'Para vender os mesmos produtos outra vez, comece uma nova venda.',
      ],
      canSellMissing: false,
    }
  }

  const { registeredItems, extraItems } = conflict
  const missing = conflict.missingItems.map((m) => ({
    quantity: m.quantity,
    description: cart.find((i) => i.productId === m.productId)?.description ?? 'produto',
  }))
  const total = brl.format(conflict.sale.totalCents / 100)

  return {
    title: `A venda nº ${number} já tinha sido gravada`,
    lines: [
      'A resposta da primeira tentativa se perdeu, mas a venda entrou. ' +
        'O que você mudou depois não foi gravado.',
      `Já entrou: ${listed(registeredItems)}. Total: ${total}.`,
      ...(missing.length > 0
        ? [
            `Não entrou: ${listed(missing)}.`,
            'Ao vender só o que faltou, receba apenas por esses produtos. ' +
              'O desconto não se repete: se for o caso, dê de novo.',
          ]
        : []),
      ...(extraItems.length > 0
        ? [
            `Entrou, mas não está mais no carrinho: ${listed(extraItems)}. ` +
              `Se não saiu da loja, faça a devolução na venda nº ${number}.`,
          ]
        : []),
      ...(missing.length === 0 && extraItems.length === 0
        ? [
            'Os produtos são os mesmos. Vale o pagamento, o desconto, o preço e o cliente ' +
              `que estão na venda nº ${number}.`,
          ]
        : []),
    ],
    canSellMissing: missing.length > 0,
  }
}
