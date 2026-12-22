import { describe, expect, it } from 'vitest'
import { medidaReduzida } from './arquivos-api'

describe('medida da foto reduzida — NR-285', () => {
  it.each([
    [4000, 3000, 800, 600],
    [3000, 4000, 600, 800],
    [800, 800, 800, 800],
    /* Imagem pequena nao cresce: aumentar so borra e pesa. */
    [120, 90, 120, 90],
    /* Panorama nao pode virar imagem de altura zero. */
    [10_000, 3, 800, 1],
  ])('%i x %i vira %i x %i', (largura, altura, l, a) => {
    expect(medidaReduzida(largura, altura, 800)).toEqual({ largura: l, altura: a })
  })
})
