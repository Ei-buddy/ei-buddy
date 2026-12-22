import { describe, expect, it } from 'vitest'
import { lerConteudo, totalDeRegistros } from './privacidade-api'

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

  it('soma os registros', () => {
    expect(
      totalDeRegistros([
        { nome: 'Vendas', registros: 2 },
        { nome: 'Clientes', registros: 3 },
      ]),
    ).toBe(5)
  })
})
