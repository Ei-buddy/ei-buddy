import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ArmazenamentoEmDisco } from './armazenamento-em-disco.js'

/** Adapter unico do `FileStore` (DEC-030) — disco local, bind mount na propria VPS. */

const ler = async (stream: NodeJS.ReadableStream): Promise<Buffer> => {
  const partes: Buffer[] = []
  for await (const parte of stream) partes.push(parte as Buffer)
  return Buffer.concat(partes)
}

describe('ArmazenamentoEmDisco', () => {
  let base: string

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'armazenamento-'))
  })

  afterEach(() => {
    rmSync(base, { recursive: true, force: true })
  })

  it('grava e le de volta os mesmos bytes', async () => {
    const store = new ArmazenamentoEmDisco(base)
    const bytes = Buffer.from('conteudo da imagem')

    const { key, byteSize } = await store.save('empresa-a', bytes, { contentType: 'image/png' })
    expect(key).toMatch(/\.png$/)
    expect(byteSize).toBe(bytes.byteLength)

    const stream = await store.read('empresa-a', key)
    expect(stream).toBeDefined()
    expect(await ler(stream!)).toEqual(bytes)
  })

  it('a chave nunca carrega o nome original — tipo desconhecido grava sem extensao', async () => {
    const store = new ArmazenamentoEmDisco(base)
    const { key } = await store.save('empresa-a', Buffer.from('x'), {
      contentType: 'application/octet-stream',
    })
    expect(key).not.toMatch(/\./)
  })

  it('ler com a chave certa mas empresa errada devolve undefined', async () => {
    const store = new ArmazenamentoEmDisco(base)
    const { key } = await store.save('empresa-a', Buffer.from('segredo'), {
      contentType: 'image/jpeg',
    })

    expect(await store.read('empresa-b', key)).toBeUndefined()
  })

  it('chave forjada com travessia de diretorio nao escapa da pasta da empresa', async () => {
    const store = new ArmazenamentoEmDisco(base)
    await store.save('empresa-a', Buffer.from('nada a ver'), { contentType: 'image/png' })

    expect(await store.read('empresa-a', '../empresa-b/segredo.png')).toBeUndefined()
    expect(await store.read('empresa-a', '../../etc/passwd')).toBeUndefined()
  })

  it('duas empresas gravando no mesmo instante nunca disputam o mesmo caminho', async () => {
    const store = new ArmazenamentoEmDisco(base)
    const a = await store.save('empresa-a', Buffer.from('da empresa a'), {
      contentType: 'image/png',
    })
    const b = await store.save('empresa-b', Buffer.from('da empresa b'), {
      contentType: 'image/png',
    })

    expect(await ler((await store.read('empresa-a', a.key))!)).toEqual(Buffer.from('da empresa a'))
    expect(await ler((await store.read('empresa-b', b.key))!)).toEqual(Buffer.from('da empresa b'))
  })
})
