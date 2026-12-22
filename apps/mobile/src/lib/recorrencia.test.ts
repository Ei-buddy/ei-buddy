import { recurrenceInputSchema } from '@na-regua/contracts'
import { describe, expect, it } from 'vitest'
import {
  MAXIMO_DE_VEZES,
  MINIMO_DE_VEZES,
  ocorrenciaDe,
  OPCOES_DE_REPETICAO,
  resumoDoEncerramento,
  vezesDoTexto,
} from './recorrencia'

describe('conta que se repete — NR-280', () => {
  it('os limites e as frequencias sao os do contrato', () => {
    const aceita = (frequency: string, occurrences: number) =>
      recurrenceInputSchema.safeParse({ frequency, occurrences }).success

    expect([aceita('monthly', MINIMO_DE_VEZES - 1), aceita('monthly', MINIMO_DE_VEZES)]).toEqual([
      false,
      true,
    ])
    expect([aceita('monthly', MAXIMO_DE_VEZES), aceita('monthly', MAXIMO_DE_VEZES + 1)]).toEqual([
      true,
      false,
    ])
    for (const { valor } of OPCOES_DE_REPETICAO.filter((o) => o.valor !== '')) {
      expect(aceita(valor, 12)).toBe(true)
    }
  })

  it('le quantas vezes, e recusa o que nao da para repetir', () => {
    expect(vezesDoTexto(' 12 ')).toBe(12)
    expect(['', '0', '1', '121', '2,5', '-3', 'doze'].map(vezesDoTexto)).toEqual(
      Array.from({ length: 7 }, () => null),
    )
  })

  it('a conta avulsa nao tem posicao na serie', () => {
    expect(
      ocorrenciaDe({ recurrenceId: null, occurrenceNumber: null, occurrenceCount: null }),
    ).toBe(null)
    expect(ocorrenciaDe({})).toBe(null)
    expect(ocorrenciaDe({ recurrenceId: 'r1', occurrenceNumber: 3, occurrenceCount: 12 })).toEqual({
      recurrenceId: 'r1',
      numero: 3,
      total: 12,
    })
  })

  it('o encerramento diz quantas sairam e quantas ficaram', () => {
    expect(resumoDoEncerramento({ cancelled: 8, kept: 4 })).toBe(
      'Recorrência encerrada: 8 contas futuras canceladas, 4 mantidas.',
    )
    expect(resumoDoEncerramento({ cancelled: 1, kept: 1 })).toBe(
      'Recorrência encerrada: 1 conta futura cancelada, 1 mantida.',
    )
    expect(resumoDoEncerramento({ cancelled: 2, kept: 0 })).toBe(
      'Recorrência encerrada: 2 contas futuras canceladas.',
    )
  })
})
