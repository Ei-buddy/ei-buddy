import type { FileContentType } from '@na-regua/contracts'

const comeca = (bytes: Uint8Array, assinatura: readonly number[], aPartirDe = 0): boolean =>
  assinatura.every((b, i) => bytes[aPartirDe + i] === b)

const RIFF = [0x52, 0x49, 0x46, 0x46]
const WEBP = [0x57, 0x45, 0x42, 0x50]
const PDF = [0x25, 0x50, 0x44, 0x46, 0x2d]

/**
 * O tipo do arquivo, lido do CONTEUDO — NR-285, RNF-027.
 *
 * O nome e o `content-type` do pedido sao o que quem envia diz que e. Um HTML
 * chamado `foto.jpg` seria devolvido depois pelo nosso proprio endereco, e
 * rodaria script com a sessao de quem abrisse. Por isso o que vale e a
 * assinatura no comeco do arquivo, e o que nao se reconhece e recusado.
 */
export function tipoDoArquivo(bytes: Uint8Array): FileContentType | undefined {
  if (comeca(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg'
  if (comeca(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png'
  if (comeca(bytes, RIFF) && comeca(bytes, WEBP, 8)) return 'image/webp'
  if (comeca(bytes, PDF)) return 'application/pdf'
  return undefined
}
