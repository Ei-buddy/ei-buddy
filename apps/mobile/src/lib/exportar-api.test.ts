import { describe, expect, it, vi } from 'vitest'

/* Modulos nativos: aqui so interessa ler o cabecalho. */
vi.mock('expo/fetch', () => ({ fetch: vi.fn() }))
vi.mock('expo-file-system', () => ({ File: class {}, Paths: {} }))
vi.mock('expo-sharing', () => ({ isAvailableAsync: vi.fn(), shareAsync: vi.fn() }))
vi.mock('./session', () => ({ lerToken: vi.fn() }))

const { lerConteudo } = await import('./exportar-api')

describe('conteudo do pacote de exportacao — NR-284', () => {
  it('le o cabecalho da api, com acento', () => {
    const cabecalho = encodeURIComponent(JSON.stringify([['Devoluções', 4]]))
    expect(lerConteudo(cabecalho)).toEqual([{ nome: 'Devoluções', registros: 4 }])
  })

  /* O arquivo ja foi baixado: nao saber o conteudo nao pode virar erro. */
  it('cabecalho ausente ou ilegivel vira lista vazia', () => {
    expect(lerConteudo(null)).toEqual([])
    expect(lerConteudo('%E0%A4%A')).toEqual([])
    expect(lerConteudo('nao-e-json')).toEqual([])
  })
})
