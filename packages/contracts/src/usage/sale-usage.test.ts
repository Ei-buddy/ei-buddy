import { beforeEach, describe, expect, it } from 'vitest'
import { createSaleUsage, type SaleUsage } from './sale-usage.js'

/** Os passos de uma venda, e quando ela conta como abandonada — FR-029, NR-413. */

const COFFEE = { produtoId: 'cafe' }
const RICE = { produtoId: 'arroz' }

let events: string[]
let sale: SaleUsage

beforeEach(() => {
  events = []
  sale = createSaleUsage((name) => events.push(name))
})

function fillCart(): void {
  sale.start()
  sale.cartChanged([], [COFFEE])
}

describe('a venda abandonada', () => {
  it.each([
    ['logo depois de iniciar', () => sale.start(), 'sale_started'],
    ['com item no carrinho', () => fillCart(), 'sale_item_added'],
    [
      'no pagamento',
      () => {
        fillCart()
        sale.paymentChosen()
      },
      'sale_payment_chosen',
    ],
  ])('%s: a ultima acao e o evento anterior', (_when, steps, lastAction) => {
    steps()
    sale.abandon()
    expect(events.slice(-2)).toEqual([lastAction, 'sale_abandoned'])
  })

  it('limpar e depois sair da tela conta uma vez', () => {
    fillCart()
    sale.abandon()
    sale.abandon()
    expect(events.filter((name) => name === 'sale_abandoned')).toHaveLength(1)
  })

  it('abrir a tela e sair sem comecar nao e venda', () => {
    sale.abandon()
    expect(events).toEqual([])
  })

  it('a venda seguinte comeca do zero', () => {
    fillCart()
    sale.abandon()
    sale.start()
    expect(events.slice(-2)).toEqual(['sale_abandoned', 'sale_started'])
  })
})

describe('a venda concluida nunca e tambem abandonada', () => {
  it('concluida, a saida da tela nao conta', () => {
    fillCart()
    sale.closing()
    sale.completed()
    sale.abandon()
    expect(events).not.toContain('sale_abandoned')
  })

  it('aba fechada com o pedido no caminho: pode ter entrado', () => {
    fillCart()
    sale.closing()
    sale.abandon()
    expect(events).not.toContain('sale_abandoned')
  })

  it('a resposta se perdeu, e a tentativa seguinte foi recusada: ainda pode ter entrado', () => {
    fillCart()
    sale.closing()
    sale.closing()
    sale.refused()
    sale.abandon()
    expect(events).not.toContain('sale_abandoned')
  })

  it('recusada pelo servidor nao entrou: sair depois e abandono', () => {
    fillCart()
    sale.closing()
    sale.refused()
    sale.abandon()
    expect(events.at(-1)).toBe('sale_abandoned')
  })
})

describe('sem contar duas vezes', () => {
  it('trocar o cliente no meio nao inicia outra venda', () => {
    sale.start()
    sale.start()
    expect(events).toEqual(['sale_started'])
  })

  it('mais unidades ou menos itens nao sao item adicionado', () => {
    sale.cartChanged([COFFEE], [COFFEE])
    sale.cartChanged([COFFEE, RICE], [RICE])
    expect(events).toEqual([])
    sale.cartChanged([COFFEE], [COFFEE, RICE])
    expect(events).toEqual(['sale_item_added'])
  })
})
