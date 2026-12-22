import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { inteiroDoTexto } from './valor'

describe('inteiroDoTexto — NR-294', () => {
  it.each([
    ['12', 12],
    [' 3 ', 3],
    ['0', 0],
    ['1.000', 1000],
    ['12.500', 12500],
    ['1.000.000', 1_000_000],
  ])('le %s como %d unidades', (texto, unidades) => {
    expect(inteiroDoTexto(texto)).toBe(unidades)
  })

  it.each(['', 'abc', '-1', '2,5', '2.5', '1.00', '10 cx'])('recusa %s', (texto) => {
    expect(inteiroDoTexto(texto)).toBeNull()
  })
})

/*
 * "1.500" virava R$ 1,50 na pendencia do cliente, no preco da ficha e na meta
 * diaria — cada tela com a propria conta. Valor em dinheiro se le em
 * `lib/valor`, e em mais lugar nenhum. Percentual nao tem milhar: fica fora.
 */
it('nenhuma tela converte valor ou quantidade por conta propria — NR-294', () => {
  const raizes = [join(import.meta.dirname, '..'), join(import.meta.dirname, '../../app')]
  const proprias = raizes
    .flatMap((raiz) =>
      readdirSync(raiz, { recursive: true, encoding: 'utf8' }).map((f) => join(raiz, f)),
    )
    .filter((f) => f.endsWith('.tsx'))
    .filter((f) =>
      /(Number|parseFloat)\([^\n]*replace\(',', '\.'\)|parseInt\([^\n]*(quantidade|valor|preco|contagem)/u.test(
        readFileSync(f, 'utf8').replace(/^.*[pP]ercentual.*$/gmu, ''),
      ),
    )
  expect(proprias).toEqual([])
})
