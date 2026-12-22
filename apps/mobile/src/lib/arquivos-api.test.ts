import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Escolher, reduzir e enviar arquivo no app — NR-285. */

const camera = vi.fn()
const galeria = vi.fn()
const permissao = vi.fn()
const documento = vi.fn()
const resize = vi.fn()

vi.mock('expo-image-picker', () => ({
  launchCameraAsync: camera,
  launchImageLibraryAsync: galeria,
  requestCameraPermissionsAsync: permissao,
}))
vi.mock('expo-image-manipulator', () => ({
  SaveFormat: { JPEG: 'jpeg' },
  ImageManipulator: {
    manipulate: () => ({
      resize,
      renderAsync: async () => ({ saveAsync: async () => ({ uri: 'file:///reduzida.jpg' }) }),
    }),
  },
}))
vi.mock('expo-document-picker', () => ({ getDocumentAsync: documento }))
vi.mock('expo-file-system', () => ({
  File: class {
    constructor(private readonly uri: string) {}
    async bytes() {
      if (this.uri.includes('sumiu')) throw new Error('ENOENT')
      return new Uint8Array([1, 2, 3])
    }
  },
}))
vi.mock('./session', () => ({ lerToken: async () => 'token-1', expirarSessao: vi.fn() }))

const { enviarArquivo, escolherImagem, escolherPdf, ladoAReduzir } = await import('./arquivos-api')

const foto = (width: number, height: number) => ({
  canceled: false,
  assets: [{ uri: 'file:///IMG_1.HEIC', width, height, fileName: 'IMG_1.HEIC' }],
})

beforeEach(() => {
  vi.resetAllMocks()
  permissao.mockResolvedValue({ granted: true })
})

describe('escolher imagem', () => {
  it('devolve a imagem reduzida, em JPG', async () => {
    galeria.mockResolvedValue(foto(3000, 4000))
    expect(await escolherImagem('galeria', 800)).toEqual({
      ok: true,
      arquivo: { uri: 'file:///reduzida.jpg', nome: 'IMG_1.HEIC', tipo: 'image/jpeg' },
    })
    expect(resize).toHaveBeenCalledWith({ height: 800 })
  })

  it('imagem que ja cabe nao e esticada', async () => {
    galeria.mockResolvedValue(foto(400, 300))
    await escolherImagem('galeria', 800)
    expect(resize).not.toHaveBeenCalled()
  })

  it('desistir nao e erro', async () => {
    camera.mockResolvedValue({ canceled: true, assets: null })
    expect(await escolherImagem('camera', 800)).toEqual({ ok: true, arquivo: null })
  })

  it('sem permissao, diz onde liberar e nao abre a camera', async () => {
    permissao.mockResolvedValue({ granted: false })
    const r = await escolherImagem('camera', 800)
    expect(r).toMatchObject({ ok: false, erro: expect.stringContaining('configurações') })
    expect(camera).not.toHaveBeenCalled()
  })

  it('galeria nao pede permissao: quem escolhe e o sistema', async () => {
    galeria.mockResolvedValue({ canceled: true, assets: null })
    await escolherImagem('galeria', 800)
    expect(permissao).not.toHaveBeenCalled()
  })

  it('falha do aparelho vira uma frase', async () => {
    galeria.mockRejectedValue(new Error('x'))
    expect(await escolherImagem('galeria', 800)).toMatchObject({ ok: false })
  })
})

it.each([
  [4000, 3000, { width: 800 }],
  [3000, 4000, { height: 800 }],
  [800, 800, null],
])('lado a reduzir de %i x %i', (l, a, esperado) => {
  expect(ladoAReduzir(l, a, 800)).toEqual(esperado)
})

it('escolhe PDF', async () => {
  documento.mockResolvedValue({
    canceled: false,
    assets: [{ uri: 'file:///n.pdf', name: 'n.pdf' }],
  })
  expect(await escolherPdf()).toEqual({
    ok: true,
    arquivo: { uri: 'file:///n.pdf', nome: 'n.pdf', tipo: 'application/pdf' },
  })
})

it('envia os bytes com o tipo, a finalidade e a sessao', async () => {
  const fetch = vi.fn(async () => Response.json({ id: 'arq-1' }, { status: 201 }))
  vi.stubGlobal('fetch', fetch)
  const r = await enviarArquivo('ticket', {
    uri: 'file:///a.jpg',
    nome: 'erro na tela.jpg',
    tipo: 'image/jpeg',
  })
  expect(r).toEqual({ ok: true, dados: { id: 'arq-1' } })
  const [url, opcoes] = fetch.mock.calls[0] as unknown as [string, RequestInit]
  expect(url).toMatch(/\/arquivos\?purpose=ticket&fileName=erro\+na\+tela\.jpg$/)
  expect(opcoes).toMatchObject({
    method: 'POST',
    headers: { 'content-type': 'image/jpeg', authorization: 'Bearer token-1' },
    body: new Uint8Array([1, 2, 3]),
  })
})

it('arquivo que o sistema limpou vira uma frase, e nao tela travada', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const r = await enviarArquivo('product', { uri: 'file:///sumiu.jpg', nome: 'a', tipo: 'x' })
  expect(r).toMatchObject({ ok: false, message: expect.stringContaining('Escolha de novo') })
  expect(fetch).not.toHaveBeenCalled()
})
