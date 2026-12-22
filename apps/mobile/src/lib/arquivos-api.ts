import { getDocumentAsync } from 'expo-document-picker'
import { File } from 'expo-file-system'
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator'
import {
  launchCameraAsync,
  launchImageLibraryAsync,
  requestCameraPermissionsAsync,
} from 'expo-image-picker'
import { API_URL, chamarApi, type Resposta } from './api'

/** Foto do produto e anexo do chamado — NR-285, RF-017, US-062. */

export type Arquivo = {
  id: string
  fileName: string
  contentType: string
  byteSize: number
}

export const caminhoDoArquivo = (id: string): string => `/arquivos/${encodeURIComponent(id)}`

/** O anexo de um chamado de qualquer loja — so o Super Admin abre. */
export const caminhoDoAnexoNaPlataforma = (id: string): string =>
  `/admin/chamados/anexos/${encodeURIComponent(id)}`

/** A imagem da api, com a sessao: nenhum arquivo da loja e publico. */
export const fonteDaImagem = (caminho: string, token: string) => ({
  uri: `${API_URL}${caminho}`,
  headers: { authorization: `Bearer ${token}` },
})

/** Um arquivo no aparelho, escolhido e ainda nao enviado. */
export type ArquivoLocal = { readonly uri: string; readonly nome: string; readonly tipo: string }

/** `arquivo` nulo = a pessoa desistiu de escolher. */
export type Escolha =
  | { readonly ok: true; readonly arquivo: ArquivoLocal | null }
  | { readonly ok: false; readonly erro: string }

/** Maior lado, em pixels. A foto do produto aparece pequena em toda tela. */
export const LADO_DA_FOTO = 800
/** O anexo e print de tela: precisa dar para ler o texto. */
export const LADO_DO_ANEXO = 2000

/**
 * O lado a reduzir, ou nada quando a imagem ja cabe. So um: o outro acompanha,
 * sem mudar a proporcao.
 */
export function ladoAReduzir(
  largura: number,
  altura: number,
  lado: number,
): { width: number } | { height: number } | null {
  if (Math.max(largura, altura) <= lado) return null
  return largura >= altura ? { width: lado } : { height: lado }
}

/**
 * Tira ou escolhe uma imagem, ja reduzida e em JPG.
 *
 * Reduz no aparelho: a foto da camera tem 5 MB, e a internet do balcao e a do
 * celular. De quebra, refazer a imagem tira os dados escondidos da camera,
 * inclusive o lugar onde a foto foi feita — e troca o HEIC do iPhone por JPG.
 */
export async function escolherImagem(origem: 'camera' | 'galeria', lado: number): Promise<Escolha> {
  try {
    if (origem === 'camera' && !(await requestCameraPermissionsAsync()).granted) {
      return {
        ok: false,
        erro: 'Sem permissão para usar a câmera. Libere nas configurações do celular.',
      }
    }
    const abrir = origem === 'camera' ? launchCameraAsync : launchImageLibraryAsync
    const r = await abrir({ mediaTypes: ['images'], quality: 1 })
    const escolhida = r.assets?.[0]
    if (r.canceled || escolhida === undefined) return { ok: true, arquivo: null }

    const edicao = ImageManipulator.manipulate(escolhida.uri)
    const medida = ladoAReduzir(escolhida.width, escolhida.height, lado)
    if (medida !== null) edicao.resize(medida)
    const pronta = await (
      await edicao.renderAsync()
    ).saveAsync({ format: SaveFormat.JPEG, compress: 0.82 })

    return {
      ok: true,
      arquivo: { uri: pronta.uri, nome: escolhida.fileName ?? 'foto.jpg', tipo: 'image/jpeg' },
    }
  } catch {
    return { ok: false, erro: 'Não deu para abrir esta imagem. Tente outra.' }
  }
}

export async function escolherPdf(): Promise<Escolha> {
  try {
    const r = await getDocumentAsync({ type: 'application/pdf', copyToCacheDirectory: true })
    const escolhido = r.assets?.[0]
    if (r.canceled || escolhido === undefined) return { ok: true, arquivo: null }
    return {
      ok: true,
      arquivo: { uri: escolhido.uri, nome: escolhido.name, tipo: 'application/pdf' },
    }
  } catch {
    return { ok: false, erro: 'Não deu para abrir este arquivo. Tente outro.' }
  }
}

/** Envia o arquivo e devolve o id com que o produto ou a mensagem o citam. */
export async function enviarArquivo(
  finalidade: 'product' | 'ticket',
  arquivo: ArquivoLocal,
): Promise<Resposta<Arquivo>> {
  let bytes: Uint8Array<ArrayBuffer>
  try {
    bytes = await new File(arquivo.uri).bytes()
  } catch {
    /* O sistema limpa a pasta temporaria quando falta espaco no aparelho. */
    const message = 'O arquivo não está mais no aparelho. Escolha de novo.'
    return { ok: false, status: 0, code: 'FILE_GONE', message, corpo: null }
  }
  const query = new URLSearchParams({ purpose: finalidade, fileName: arquivo.nome.slice(-200) })
  return chamarApi<Arquivo>(`/arquivos?${query.toString()}`, {
    method: 'POST',
    arquivo: { bytes, tipo: arquivo.tipo },
  })
}
