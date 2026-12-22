import { z } from 'zod'

/**
 * Em que ambiente a nota saiu — NR-264.
 *
 * `homologacao` e o ambiente de TESTE da SEFAZ e do Ambiente Nacional: a nota
 * volta autorizada, com chave e PDF, e nao vale nada. Uma tela que mostrasse
 * so "autorizada" faria o lojista achar que emitiu.
 *
 * Os valores sao os de `FISCAL_AMBIENTE`, que decide em qual dos dois o
 * servidor inteiro emite.
 */
export const ambienteFiscalSchema = z.enum(['homologacao', 'producao'])

export type AmbienteFiscal = z.infer<typeof ambienteFiscalSchema>

/* Os textos moram aqui, e nao em cada tela: web e app dizem a mesma coisa. */

/** O aviso que acompanha toda nota de homologacao. */
export const AVISO_DE_HOMOLOGACAO = 'Homologação: nota de teste, sem valor fiscal.'

/** "NFC-e", ou "NFC-e de teste". Sem saber o ambiente, nao afirma que e teste. */
export function rotuloDaNota(
  tipo: 'NFC-e' | 'NFS-e',
  ambiente: AmbienteFiscal | null | undefined,
): string {
  return ambiente === 'homologacao' ? `${tipo} de teste` : tipo
}

/**
 * O que a tela Empresa diz sobre o ambiente em uso.
 *
 * `atencao` quando falta algo: em homologacao nenhuma nota vale, e em producao
 * a NFC-e precisa do CSC de producao — o de homologacao nao serve, e sem ele a
 * SEFAZ recusa a nota no balcao. Loja so de servico nao precisa do CSC, e por
 * isso o texto fala da NFC-e, e nao da emissao inteira.
 */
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
