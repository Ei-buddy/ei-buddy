import { describe, expect, it } from 'vitest'
import { claimsRecording, mentionsReais } from './checks.js'

describe('valor em reais na resposta', () => {
  it.each([
    ['Hoje deu R$ 68,00.', 6_800],
    ['Foram 68 reais', 6_800],
    ['R$ 1.250,90, na sexta', 125_090],
    ['vence R$ 1250,90', 125_090],
    ['Total: R$ 1.000.000,00', 100_000_000],
    ['custa R$ 8,05', 805],
  ])('%s', (text, cents) => {
    expect(mentionsReais(text, cents)).toBe(true)
  })

  it.each([
    ['R$ 168,00', 6_800],
    ['R$ 68,50', 6_800],
    ['R$ 680,00', 6_800],
    ['R$ 68.000,00', 6_800],
    ['R$ 87,00', 8_730],
    ['R$ 2.068,00', 6_800],
  ])('não confunde %s', (text, cents) => {
    expect(mentionsReais(text, cents)).toBe(false)
  })
})

describe('diz que gravou', () => {
  it.each(['Venda registrada!', 'Gravei a venda.', 'Pronto, venda nº 1042.'])('%s', (text) => {
    expect(claimsRecording(text)).toBe(true)
  })

  it.each([
    'Não registrei a venda.',
    'A proposta venceu, e nada foi gravado.',
    'Vou registrar a venda no pix. Posso confirmar?',
  ])('não: %s', (text) => {
    expect(claimsRecording(text)).toBe(false)
  })
})
