import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createArquivosEmDisco, RESERVA_DO_DISCO_BYTES } from './arquivos-em-disco.js'

/** Os arquivos das lojas no disco — NR-285. */
describe('arquivos em disco', () => {
  let base: string
  let pasta: string

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), 'teste-arquivos-'))
    pasta = join(base, 'arquivos')
  })
  afterEach(() => rm(base, { recursive: true, force: true }))

  const bytes = new Uint8Array([1, 2, 3])

  it('grava, le e apaga; a pasta nasce sozinha', async () => {
    const disco = createArquivosEmDisco(pasta)
    await disco.put('loja/a.jpg', bytes)
    expect([...(await disco.get('loja/a.jpg'))!]).toEqual([1, 2, 3])
    expect(await readdir(join(pasta, 'loja'))).toEqual(['a.jpg'])

    await disco.remove('loja/a.jpg')
    expect(await disco.get('loja/a.jpg')).toBeUndefined()
    await expect(disco.remove('loja/a.jpg')).resolves.toBeUndefined()
  })

  it.each(['../segredo.txt', '/etc/passwd', 'loja/../../segredo.txt', '.'])(
    'nao sai da pasta: %s',
    async (caminho) => {
      await writeFile(join(base, 'segredo.txt'), 'x')
      const disco = createArquivosEmDisco(pasta)
      await expect(disco.get(caminho)).rejects.toThrow('fora da pasta')
      await expect(disco.put(caminho, bytes)).rejects.toThrow('fora da pasta')
      await expect(disco.remove(caminho)).rejects.toThrow('fora da pasta')
    },
  )

  it('para de aceitar antes de tomar o espaco do banco', async () => {
    const disco = createArquivosEmDisco(pasta, async () => RESERVA_DO_DISCO_BYTES + 2)
    await expect(disco.put('loja/a.jpg', bytes)).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(await readdir(join(pasta, 'loja'))).toEqual([])
  })
})
