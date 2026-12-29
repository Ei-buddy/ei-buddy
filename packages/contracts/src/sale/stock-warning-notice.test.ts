import { describe, expect, it } from 'vitest'
import { stockWarningNotice } from './stock-warning-notice.js'

describe('stockWarningNotice — RF-028', () => {
  it('diz o produto, quanto saiu e quanto havia', () => {
    expect(
      stockWarningNotice([
        { description: 'Café 500g', requested: 2, available: 1 },
        { description: 'Pão francês', requested: 3, available: -4 },
      ]),
    ).toBe(
      'Venda feita sem estoque suficiente: Café 500g (vendeu 2, havia 1), ' +
        'Pão francês (vendeu 3, havia 0). Confira a contagem.',
    )
  })

  it('sem aviso, nao ha texto', () => {
    expect(stockWarningNotice([])).toBeNull()
  })
})
