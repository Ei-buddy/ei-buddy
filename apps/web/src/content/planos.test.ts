import { PLANOS } from '@na-regua/contracts'
import { describe, expect, it } from 'vitest'
import { planos } from './site'

/**
 * Os precos da pagina inicial sao os que a api cobra — NR-075.
 *
 * O conteudo do site repete os planos porque o bundler do Next nao resolve o
 * pacote de contratos. Este teste e a amarra: mudar o preco de um lado so
 * quebra aqui, e nao na primeira fatura de alguem.
 */
describe('planos do site', () => {
  it('codigos e precos iguais aos do contrato, na mesma ordem', () => {
    expect(planos.itens.map((p) => [p.code, p.priceCents])).toEqual(
      PLANOS.map((p) => [p.code, p.monthlyPriceCents]),
    )
  })
})
