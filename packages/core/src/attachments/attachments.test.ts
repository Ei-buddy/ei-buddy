import { describe, expect, it } from 'vitest'
import { isAppError } from '../app-error.js'
import type { ExecutionContext } from '../context.js'
import { getAttachment, getAttachmentForPlatformAdmin, saveAttachment } from './attachments.js'
import { InMemoryAttachmentRepository, InMemoryFileStore } from './fakes.js'

const AGORA = new Date('2026-12-22T12:00:00.000Z')

function contexto(over: Partial<ExecutionContext> = {}): ExecutionContext {
  return {
    companyId: 'empresa-a',
    userId: 'usr-1',
    role: 'owner',
    channel: 'app',
    requestId: 'req-1',
    now: AGORA,
    ...over,
  }
}

async function pegaErro(fn: () => Promise<unknown>) {
  try {
    await fn()
    return undefined
  } catch (e) {
    return e
  }
}

function cenario() {
  const files = new InMemoryFileStore()
  const attachments = new InMemoryAttachmentRepository()
  return { deps: { files, attachments }, files, attachments }
}

async function ler(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const partes: Buffer[] = []
  for await (const parte of stream) partes.push(parte as Buffer)
  return Buffer.concat(partes)
}

describe('anexo generico — DEC-030', () => {
  it('grava e le de volta os mesmos bytes, pelo mesmo id', async () => {
    const { deps } = cenario()
    const bytes = Buffer.from('conteudo')

    const gravado = await saveAttachment(deps, contexto(), {
      entityType: 'product',
      entityId: 'prod-1',
      contentType: 'image/png',
      bytes,
    })
    expect(gravado.byteSize).toBe(bytes.byteLength)

    const { attachment, stream } = await getAttachment(deps, contexto(), gravado.id)
    expect(attachment).toEqual(gravado)
    expect(await ler(stream)).toEqual(bytes)
  })

  it('anexo de outra empresa: 404, nao 403 — mesmo criterio das demais fichas', async () => {
    const { deps } = cenario()
    const gravado = await saveAttachment(deps, contexto({ companyId: 'empresa-a' }), {
      entityType: 'ticket',
      entityId: 'tkt-1',
      contentType: 'application/pdf',
      bytes: Buffer.from('x'),
    })

    const erro = await pegaErro(() =>
      getAttachment(deps, contexto({ companyId: 'empresa-b' }), gravado.id),
    )
    expect(isAppError(erro) && erro.code).toBe('NOT_FOUND')
  })

  it('id inexistente: 404', async () => {
    const { deps } = cenario()
    const erro = await pegaErro(() => getAttachment(deps, contexto(), 'nao-existe'))
    expect(isAppError(erro) && erro.code).toBe('NOT_FOUND')
  })

  describe('caminho do Super Admin', () => {
    function cenarioComAdmin(admins: readonly string[]) {
      const base = cenario()
      const access = { isPlatformAdmin: async (userId: string) => admins.includes(userId) }
      return { ...base, deps: { ...base.deps, access } }
    }

    it('Super Admin le anexo de qualquer empresa', async () => {
      const { deps } = cenarioComAdmin(['super-1'])
      const gravado = await saveAttachment(deps, contexto({ companyId: 'empresa-b' }), {
        entityType: 'ticket',
        entityId: 'tkt-2',
        contentType: 'image/jpeg',
        bytes: Buffer.from('y'),
      })

      const { attachment, stream } = await getAttachmentForPlatformAdmin(
        deps,
        'super-1',
        gravado.id,
      )
      expect(attachment.companyId).toBe('empresa-b')
      expect(await ler(stream)).toEqual(Buffer.from('y'))
    })

    it('quem nao e Super Admin recebe 403, sem vazar se o anexo existe', async () => {
      const { deps } = cenarioComAdmin(['super-1'])
      const gravado = await saveAttachment(deps, contexto(), {
        entityType: 'product',
        entityId: 'prod-2',
        contentType: 'image/png',
        bytes: Buffer.from('z'),
      })

      const erro = await pegaErro(() => getAttachmentForPlatformAdmin(deps, 'comum-1', gravado.id))
      expect(isAppError(erro) && erro.code).toBe('FORBIDDEN')
    })
  })
})
