import { describe, expect, it } from 'vitest'
import type { ExecutionContext } from '../context.js'
import { InMemoryFiles, InMemoryFileStorage } from './fakes.js'
import { type FileDeps, LIMITE_POR_LOJA_BYTES, openFile, uploadFile } from './files.js'

/** Foto do produto e anexo do chamado — NR-285. */

const AGORA = new Date('2026-12-22T15:00:00Z')

const ctx = (extra: Partial<ExecutionContext> = {}): ExecutionContext =>
  ({
    companyId: 'empresa-1',
    userId: 'usuario-1',
    role: 'owner',
    channel: 'web',
    now: AGORA,
    ...extra,
  }) as ExecutionContext

const JPG = [0xff, 0xd8, 0xff, 0xe0]
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const WEBP = [...Buffer.from('RIFF1234WEBPVP8 ')]
const PDF = [...Buffer.from('%PDF-1.7\n')]

const arquivo = (comeco: readonly number[], tamanho = 100) => {
  const bytes = new Uint8Array(tamanho)
  bytes.set(comeco)
  return bytes
}

function cenario() {
  const files = new InMemoryFiles()
  const storage = new InMemoryFileStorage()
  let n = 0
  const deps: FileDeps = { files, storage, newId: () => `arq-${(n += 1)}` }
  return { deps, files, storage }
}

const foto = (bytes = arquivo(JPG)) => ({
  purpose: 'product' as const,
  fileName: 'cafe.jpg',
  bytes,
})

describe('enviar arquivo', () => {
  it('guarda na pasta da empresa, com o id no nome, e devolve o que a tela cita', async () => {
    const { deps, storage } = cenario()

    const salvo = await uploadFile(deps, ctx(), foto())

    expect(salvo).toEqual({
      id: 'arq-1',
      fileName: 'cafe.jpg',
      contentType: 'image/jpeg',
      byteSize: 100,
    })
    expect([...storage.conteudo.keys()]).toEqual(['empresa-1/arq-1.jpg'])
  })

  it.each([
    ['image/jpeg', JPG],
    ['image/png', PNG],
    ['image/webp', WEBP],
    ['application/pdf', PDF],
  ])('reconhece %s pelo conteudo', async (tipo, comeco) => {
    const { deps } = cenario()
    const salvo = await uploadFile(deps, ctx(), {
      purpose: 'ticket',
      fileName: 'sem-extensao',
      bytes: arquivo(comeco),
    })
    expect(salvo.contentType).toBe(tipo)
  })

  /* O arquivo volta depois pelo nosso endereco: HTML disfarcado rodaria script
     com a sessao de quem abrisse. */
  it.each([
    ['HTML chamado foto.jpg', [...Buffer.from('<html><script>alert(1)</script>')]],
    ['SVG, que leva script', [...Buffer.from('<svg xmlns="http://www.w3.org/2000/svg">')]],
    ['RIFF que nao e WebP', [...Buffer.from('RIFF1234WAVEfmt ')]],
    ['vazio', []],
  ])('recusa %s', async (_nome, comeco) => {
    const { deps, storage } = cenario()
    await expect(uploadFile(deps, ctx(), foto(arquivo(comeco)))).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    })
    expect(storage.conteudo.size).toBe(0)
  })

  it('PDF serve de anexo, e nao de foto', async () => {
    const { deps } = cenario()
    await expect(uploadFile(deps, ctx(), foto(arquivo(PDF)))).rejects.toThrow(
      'A foto precisa ser JPG, PNG ou WebP.',
    )
  })

  it('recusa acima do teto de cada finalidade', async () => {
    const { deps } = cenario()
    const tresMega = arquivo(JPG, 3 * 1024 * 1024)
    await expect(uploadFile(deps, ctx(), foto(tresMega))).rejects.toThrow('passa de 2 MB')
    await expect(
      uploadFile(deps, ctx(), { ...foto(tresMega), purpose: 'ticket' }),
    ).resolves.toBeDefined()
  })

  it('para no limite de espaco da loja, e a outra loja segue', async () => {
    const { deps, files } = cenario()
    await uploadFile(deps, ctx(), foto())
    files.registros[0] = { ...files.registros[0]!, byteSize: LIMITE_POR_LOJA_BYTES - 50 }

    await expect(uploadFile(deps, ctx(), foto())).rejects.toMatchObject({ code: 'CONFLICT' })
    await expect(uploadFile(deps, ctx({ companyId: 'empresa-2' }), foto())).resolves.toBeDefined()
  })

  it('se o banco recusa o registro, o conteudo nao fica para tras', async () => {
    const { deps, files, storage } = cenario()
    files.falhar = true
    await expect(uploadFile(deps, ctx(), foto())).rejects.toThrow('banco indisponivel')
    expect(storage.conteudo.size).toBe(0)
  })

  it('apaga o que ficou solto ha mais de um dia, e so isso', async () => {
    const { deps, files, storage } = cenario()
    const ontem = new Date(AGORA.getTime() - 25 * 3_600_000)
    const trocada = await uploadFile(deps, ctx({ now: ontem }), foto())
    const emUso = await uploadFile(deps, ctx({ now: ontem }), foto())
    files.citados.add(emUso.id)
    const recente = await uploadFile(deps, ctx({ now: AGORA }), foto())

    const nova = await uploadFile(deps, ctx({ now: AGORA }), foto())

    expect(files.registros.map((r) => r.id)).toEqual([emUso.id, recente.id, nova.id])
    expect(storage.conteudo.has(`empresa-1/${trocada.id}.jpg`)).toBe(false)
    expect(storage.conteudo.size).toBe(3)
  })

  it('contador nao envia', async () => {
    const { deps } = cenario()
    await expect(uploadFile(deps, ctx({ role: 'accountant' }), foto())).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
  })

  /* RF-117: a loja suspensa so le, menos no suporte. */
  it('loja suspensa anexa ao chamado, e nao troca foto de produto', async () => {
    const { deps } = cenario()
    const suspensa = ctx({ subscriptionStatus: 'restricted' } as Partial<ExecutionContext>)
    await expect(uploadFile(deps, suspensa, foto())).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(
      uploadFile(deps, suspensa, { ...foto(), purpose: 'ticket' }),
    ).resolves.toBeDefined()
  })
})

describe('abrir arquivo', () => {
  it('devolve o conteudo para a propria loja', async () => {
    const { deps } = cenario()
    const { id } = await uploadFile(deps, ctx(), foto())
    const aberto = await openFile(deps, ctx({ role: 'accountant' }), id)
    expect(aberto.contentType).toBe('image/jpeg')
    expect(aberto.bytes).toHaveLength(100)
  })

  /* 404 e nao 403: 403 confirmaria que o arquivo existe. */
  it('para outra loja, o arquivo nao existe', async () => {
    const { deps } = cenario()
    const { id } = await uploadFile(deps, ctx(), foto())
    await expect(openFile(deps, ctx({ companyId: 'empresa-2' }), id)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
  })

  it('registro sem o conteudo no disco tambem e "nao encontrado"', async () => {
    const { deps, storage } = cenario()
    const { id } = await uploadFile(deps, ctx(), foto())
    storage.conteudo.clear()
    await expect(openFile(deps, ctx(), id)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })
})
