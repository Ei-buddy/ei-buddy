import { describe, expect, it } from 'vitest'
import type { SaleConflict } from './sale-conflict.js'
import { saleConflictNotice } from './sale-conflict-notice.js'

const registered = (
  over: Partial<Extract<SaleConflict, { reason: 'sale_already_registered' }>> = {},
): SaleConflict => ({
  reason: 'sale_already_registered',
  sale: { id: 'v1', number: 7, totalCents: 123_450 },
  registeredItems: [{ productId: 'cafe', description: 'Café', quantity: 2 }],
  missingItems: [],
  extraItems: [],
  ...over,
})

const cart = [
  { productId: 'cafe', description: 'Café' },
  { productId: 'pao', description: 'Pão' },
]

describe('o que a tela diz quando a venda ja existe', () => {
  it('diz o que entrou e o que faltou, e oferece vender o resto', () => {
    const notice = saleConflictNotice(
      registered({ missingItems: [{ productId: 'pao', quantity: 3 }] }),
      cart,
    )

    expect(notice.title).toBe('A venda nº 7 já tinha sido gravada')
    expect(notice.lines).toContainEqual(
      expect.stringMatching(/^Já entrou: 2× Café\. Total: R\$\s1\.234,50\.$/u),
    )
    expect(notice.lines).toContain('Não entrou: 3× Pão.')
    expect(notice.canSellMissing).toBe(true)
  })

  it('item que saiu do carrinho: manda devolver, sem oferecer venda', () => {
    const notice = saleConflictNotice(
      registered({ extraItems: [{ productId: 'cafe', description: 'Café', quantity: 1 }] }),
      cart,
    )

    expect(notice.lines.at(-1)).toBe(
      'Entrou, mas não está mais no carrinho: 1× Café. ' +
        'Se não saiu da loja, faça a devolução na venda nº 7.',
    )
    expect(notice.canSellMissing).toBe(false)
  })

  it('so mudou o pagamento: vale o que esta na venda', () => {
    const notice = saleConflictNotice(registered(), cart)

    expect(notice.lines.at(-1)).toContain('Os produtos são os mesmos.')
    expect(notice.canSellMissing).toBe(false)
  })

  it('orcamento ja vendido: nada foi gravado', () => {
    const notice = saleConflictNotice(
      { reason: 'quote_already_sold', sale: { id: 'v1', number: 7 } },
      cart,
    )

    expect(notice.title).toBe('Este orçamento já virou a venda nº 7')
    expect(notice.lines[0]).toContain('Nada foi gravado agora')
    expect(notice.canSellMissing).toBe(false)
  })
})
