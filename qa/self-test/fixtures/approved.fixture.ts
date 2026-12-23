import { cell, expect, test } from '../../campaign'

test('passa', cell({ journey: 'pdv', condition: 'caminho-feliz' }), () => undefined)

test(
  'conhecido',
  cell({
    journey: 'pdv',
    condition: 'clique-duplo',
    known: [{ triage: 'TRI-001', error: 'duas vendas' }],
  }),
  () => {
    expect(2, 'duas vendas').toBe(1)
  },
)
