import type { AmbienteFiscal } from '@na-regua/contracts'

/**
 * Os textos do ambiente fiscal — NR-264.
 *
 * Copia de `packages/contracts/src/fiscal/ambiente.ts`, e nao import: o bundler
 * do Next nao resolve os imports `.js` daquele pacote (so os TIPOS, que somem
 * na compilacao). `ambiente-fiscal.test.ts` amarra as duas: mudar o texto de um
 * lado so quebra o teste, e nao a paridade com o app em silencio.
 */

export const AVISO_DE_HOMOLOGACAO = 'Homologação: nota de teste, sem valor fiscal.'

export function rotuloDaNota(
  tipo: 'NFC-e' | 'NFS-e',
  ambiente: AmbienteFiscal | null | undefined,
): string {
  return ambiente === 'homologacao' ? `${tipo} de teste` : tipo
}

export function avisoDoAmbienteFiscal(
  ambiente: AmbienteFiscal,
  temCscProducao: boolean,
): { readonly atencao: boolean; readonly texto: string } {
  if (ambiente === 'homologacao') {
    return {
      atencao: true,
      texto: 'Emissão em homologação: as notas saem de teste, sem valor fiscal.',
    }
  }
  return temCscProducao
    ? { atencao: false, texto: 'Emissão em produção: as notas têm valor fiscal.' }
    : {
        atencao: true,
        texto:
          'Emissão em produção: as notas têm valor fiscal. Para a NFC-e, falta o CSC de produção.',
      }
}
