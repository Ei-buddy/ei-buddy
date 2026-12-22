import { afterAll, describe, expect, it } from 'vitest'
import { dataDoTexto, diaDe, formatDate, formatDateTime, mascaraData } from './format'

/* Fuso fixo: num runner em UTC o defeito que estes testes guardam nao aparece. */
const FUSO_ORIGINAL = process.env.TZ
process.env.TZ = 'America/Sao_Paulo'
afterAll(() => {
  process.env.TZ = FUSO_ORIGINAL
})

describe('data digitada', () => {
  it('mascara enquanto digita', () => {
    expect(mascaraData('0510')).toBe('05/10')
    expect(mascaraData('05102026')).toBe('05/10/2026')
  })

  it('converte para AAAA-MM-DD e recusa data que nao existe', () => {
    expect(dataDoTexto('05/10/2026')).toBe('2026-10-05')
    /* 31/02 viraria 3 de marco em silencio com `new Date`. */
    expect(dataDoTexto('31/02/2026')).toBeNull()
    expect(dataDoTexto('5/10/26')).toBeNull()
  })
})

describe('instante da api na hora de quem esta olhando — NR-276', () => {
  /* 21h30 de 31/12 em Sao Paulo ja e 2027 em Londres: dia, mes e ano errados. */
  const VENDA = '2027-01-01T00:30:00.000Z'

  it('a venda das 21h30 e de hoje, e das 21h30', () => {
    expect(formatDateTime(VENDA)).toBe('31/12/2026 21:30')
    expect(formatDate(VENDA)).toBe('31/12/2026')
    expect(diaDe(VENDA)).toBe('2026-12-31')
  })

  it('data pura nao tem fuso: vencimento nao anda para tras', () => {
    expect(formatDate('2026-12-31')).toBe('31/12/2026')
    expect(formatDateTime('2026-12-31')).toBe('31/12/2026')
    expect(diaDe('2026-12-31')).toBe('2026-12-31')
    /* A mesma data, vinda num campo de instante. */
    expect(formatDate('2026-12-31T00:00:00.000Z')).toBe('31/12/2026')
  })

  it('hora sem fuso ja e local, e o que nao se le sai como veio', () => {
    expect(formatDateTime('2026-08-24T14:32')).toBe('24/08/2026 14:32')
    expect(formatDate(null)).toBe('—')
    expect(formatDateTime('')).toBe('—')
    expect(formatDate('nunca')).toBe('nunca')
  })
})
