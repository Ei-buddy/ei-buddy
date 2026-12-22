import { pedir, type Resultado } from './http'

/** Foto do produto e anexo do chamado — NR-285, RF-017, US-062. */

export type Arquivo = {
  id: string
  fileName: string
  contentType: string
  byteSize: number
}

export const urlDoArquivo = (id: string): string => `/api/arquivos/${encodeURIComponent(id)}`

/** O anexo de um chamado de qualquer loja — so o Super Admin abre. */
export const urlDoAnexoNaPlataforma = (id: string): string =>
  `/api/admin/chamados/anexos/${encodeURIComponent(id)}`

/** Os mesmos tipos que o servidor aceita; ele confere de novo, pelo conteudo. */
export const TIPOS_DE_FOTO = 'image/jpeg,image/png,image/webp'
export const TIPOS_DE_ANEXO = `${TIPOS_DE_FOTO},application/pdf`

export const enviarArquivo = (
  finalidade: 'product' | 'ticket',
  conteudo: Blob,
  nome: string,
): Promise<Resultado<Arquivo>> =>
  pedir<Arquivo>(
    `/api/arquivos?${new URLSearchParams({ purpose: finalidade, fileName: nome.slice(-200) })}`,
    { method: 'POST', body: conteudo, headers: { 'content-type': conteudo.type } },
  )

/** Maior lado, em pixels. A foto do produto aparece pequena em toda tela. */
export const LADO_DA_FOTO = 800
/** O anexo e print de tela: precisa dar para ler o texto. */
export const LADO_DO_ANEXO = 2000
const ANEXO_GRANDE_BYTES = 2 * 1024 * 1024

/** A medida que cabe em `lado` sem mudar a proporcao. Nunca aumenta. */
export function medidaReduzida(
  largura: number,
  altura: number,
  lado: number,
): { largura: number; altura: number } {
  const escala = Math.min(1, lado / Math.max(largura, altura))
  return {
    largura: Math.max(1, Math.round(largura * escala)),
    altura: Math.max(1, Math.round(altura * escala)),
  }
}

/**
 * Reduz a imagem no proprio navegador, em JPG.
 *
 * A foto do celular tem 5 MB, e a lista mostra vinte e quatro de uma vez. De
 * quebra, redesenhar tira os dados escondidos da camera, inclusive o lugar onde
 * a foto foi feita.
 *
 * `null` quando o navegador nao sabe ler a imagem (HEIC no Chrome, por exemplo).
 */
export async function reduzirImagem(arquivo: Blob, lado: number): Promise<Blob | null> {
  let imagem: ImageBitmap
  try {
    imagem = await createImageBitmap(arquivo, { imageOrientation: 'from-image' })
  } catch {
    return null
  }

  const { largura, altura } = medidaReduzida(imagem.width, imagem.height, lado)
  const tela = document.createElement('canvas')
  tela.width = largura
  tela.height = altura
  const pincel = tela.getContext('2d')
  if (pincel === null) return null
  /* JPG nao tem transparencia, e sem o fundo ela viraria preto. */
  pincel.fillStyle = '#fff'
  pincel.fillRect(0, 0, largura, altura)
  pincel.drawImage(imagem, 0, 0, largura, altura)
  imagem.close()

  return new Promise((pronto) => tela.toBlob(pronto, 'image/jpeg', 0.82))
}

/** O anexo vai como esta; so a foto grande demais e reduzida. */
export async function prepararAnexo(arquivo: File): Promise<Blob> {
  if (!arquivo.type.startsWith('image/') || arquivo.size <= ANEXO_GRANDE_BYTES) return arquivo
  return (await reduzirImagem(arquivo, LADO_DO_ANEXO)) ?? arquivo
}
