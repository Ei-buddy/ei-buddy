import * as contrato from '@na-regua/contracts'
import { describe, expect, it } from 'vitest'
import * as tela from './ambiente-fiscal'

/** A copia da web diz o mesmo que o contrato, que o app usa — NR-264. */
describe('textos do ambiente fiscal iguais aos do contrato', () => {
  it('aviso e rotulo', () => {
    expect(tela.AVISO_DE_HOMOLOGACAO).toBe(contrato.AVISO_DE_HOMOLOGACAO)
    for (const tipo of ['NFC-e', 'NFS-e'] as const) {
      for (const ambiente of ['homologacao', 'producao', null, undefined] as const) {
        expect(tela.rotuloDaNota(tipo, ambiente)).toBe(contrato.rotuloDaNota(tipo, ambiente))
      }
    }
  })

  it('aviso da tela Empresa', () => {
    for (const ambiente of ['homologacao', 'producao'] as const) {
      for (const temCsc of [true, false]) {
        expect(tela.avisoDoAmbienteFiscal(ambiente, temCsc)).toEqual(
          contrato.avisoDoAmbienteFiscal(ambiente, temCsc),
        )
      }
    }
  })
})
