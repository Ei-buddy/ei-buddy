/**
 * Os passos de uma venda no balcao, como eventos de uso — FR-029, NR-413, NR-414.
 *
 * Do site e do app, com entrada propria no `package.json` como o `usage-catalog`.
 *
 * ABANDONADA e a venda iniciada e nao concluida que a pessoa limpou, deixou para
 * tras saindo da tela ou perdeu fechando a aba. A ultima acao dela e o evento
 * anterior da sequencia, com o mesmo identificador.
 *
 * Quem conta a venda concluida e o servidor. Se ha chance de ele ter gravado, porque
 * a resposta ainda nao veio ou se perdeu, a venda nao e abandonada: fica sem fim no
 * funil, o que e melhor que ter dois.
 */

/**
 * A resposta diz que a venda NAO foi gravada: so o 4xx. Ficam de fora a demora (408) e
 * a chave ja usada com outro carrinho (409): nas duas, uma tentativa anterior pode ter
 * entrado.
 */
export const isSaleRefusal = (status: number): boolean =>
  status >= 400 && status < 500 && status !== 408 && status !== 409

type SaleEvent = 'sale_started' | 'sale_item_added' | 'sale_payment_chosen' | 'sale_abandoned'

export type SaleUsage = {
  /** Cliente escolhido, ou venda sem cliente. Trocar o cliente nao recomeca. */
  start(): void
  /** O carrinho mudou. Mais unidades do mesmo produto nao sao outro item. */
  cartChanged(before: readonly CartLine[], after: readonly CartLine[]): void
  paymentChosen(): void
  /** O pedido de fechar saiu daqui: ate a resposta, a venda pode ter entrado. */
  closing(): void
  /** O servidor respondeu que NAO gravou. */
  refused(): void
  completed(): void
  /** Limpar a venda, sair da tela ou fechar a aba. Conta no maximo uma vez. */
  abandon(): void
}

export type CartLine = { readonly produtoId: string }

export function createSaleUsage(track: (name: SaleEvent) => void): SaleUsage {
  let isOpen = false
  let mayBeRecorded = false
  /** Ja houve uma tentativa sem resposta: a recusa da seguinte nao a desmente. */
  let hasLostAnswer = false

  const reset = (): void => {
    isOpen = false
    mayBeRecorded = false
    hasLostAnswer = false
  }

  return {
    start: () => {
      if (isOpen) return
      isOpen = true
      track('sale_started')
    },
    cartChanged: (before, after) => {
      const known = new Set(before.map(({ produtoId }) => produtoId))
      if (after.some(({ produtoId }) => !known.has(produtoId))) track('sale_item_added')
    },
    paymentChosen: () => track('sale_payment_chosen'),
    closing: () => {
      hasLostAnswer = mayBeRecorded
      mayBeRecorded = true
    },
    refused: () => {
      mayBeRecorded = hasLostAnswer
    },
    completed: reset,
    abandon: () => {
      if (isOpen && !mayBeRecorded) track('sale_abandoned')
      reset()
    },
  }
}
