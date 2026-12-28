import { cell, expect, test } from '../../campaign'

test('falha esperada sem registro', cell({ journey: 'pdv', condition: 'caminho-feliz' }), () => {
  test.fail()
  expect(1).toBe(2)
})
