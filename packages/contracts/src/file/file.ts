import { z } from 'zod'
import { idSchema } from '../common/primitives.js'

/**
 * Arquivos da loja — NR-285. A foto do produto (RF-017) e o anexo do chamado
 * (US-062).
 *
 * O arquivo sobe primeiro e ganha um id; o produto ou a mensagem o citam depois.
 */
export const FINALIDADES_DE_ARQUIVO = ['product', 'ticket'] as const

export const filePurposeSchema = z.enum(FINALIDADES_DE_ARQUIVO, {
  error: 'Finalidade de arquivo inválida.',
})

export type FilePurpose = z.infer<typeof filePurposeSchema>

export const TIPOS_DE_ARQUIVO = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
] as const

export type FileContentType = (typeof TIPOS_DE_ARQUIVO)[number]

const MEGABYTE = 1024 * 1024

/**
 * O que cada finalidade aceita.
 *
 * A foto do produto tem teto baixo porque as telas a reduzem antes de enviar: o
 * que passa de 2 MB nao veio delas. O anexo e print de tela ou documento, e vai
 * como a pessoa o tem.
 */
export const REGRAS_DO_ARQUIVO: Readonly<
  Record<FilePurpose, { readonly tipos: readonly FileContentType[]; readonly maximoBytes: number }>
> = {
  product: { tipos: ['image/jpeg', 'image/png', 'image/webp'], maximoBytes: 2 * MEGABYTE },
  ticket: { tipos: TIPOS_DE_ARQUIVO, maximoBytes: 5 * MEGABYTE },
}

/** O teto entre as finalidades: acima dele o pedido nem e lido inteiro. */
export const MAIOR_ARQUIVO_BYTES = 5 * MEGABYTE

export const uploadFileQuerySchema = z
  .object({
    purpose: filePurposeSchema,
    fileName: z.string().trim().min(1, 'O arquivo está sem nome.').max(200, 'Nome muito longo.'),
  })
  .strict()

export type UploadFileQuery = z.infer<typeof uploadFileQuerySchema>

export const fileOutputSchema = z.object({
  id: idSchema,
  fileName: z.string(),
  contentType: z.enum(TIPOS_DE_ARQUIVO),
  byteSize: z.number().int().positive(),
})

export type FileOutput = z.infer<typeof fileOutputSchema>
