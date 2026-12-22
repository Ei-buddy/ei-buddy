import { describe, expect, it } from 'vitest'
import { plural, quantos } from './plural'

describe('quantos (NR-312)', () => {
  it('um e singular; zero e o resto, plural', () => {
    expect(quantos(1, 'título')).toBe('1 título')
    expect(quantos(0, 'título')).toBe('0 títulos')
    expect(quantos(7, 'título')).toBe('7 títulos')
  })

  it('aceita o plural que nao e so um "s", e a expressao inteira', () => {
    expect(quantos(1, 'transação nova', 'transações novas')).toBe('1 transação nova')
    expect(quantos(2, 'transação nova', 'transações novas')).toBe('2 transações novas')
    expect(plural(3, 'item', 'itens')).toBe('itens')
  })

  it('numero grande sai com ponto de milhar', () => {
    expect(quantos(6783, 'título')).toBe('6.783 títulos')
  })
})
