import { InMemoryAttachmentRepository, InMemoryFileStore } from '@na-regua/core'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterEach, describe, expect, it } from 'vitest'
import { registerErrorHandler } from '../plugins/error-handler.js'
import type { AuthenticatedPrincipal } from '../plugins/execution-context.js'
import { registerMultipart } from '../plugins/multipart.js'
import { registerRateLimit } from '../plugins/rate-limit.js'
import { registerAnexosRoutes } from './anexos.js'

/** Anexo generico pelo ciclo real do Fastify, com `@fastify/multipart` de verdade — DEC-030. */

const EMPRESA_A: AuthenticatedPrincipal = { companyId: 'empresa-a', userId: 'u1', role: 'owner' }
const EMPRESA_B: AuthenticatedPrincipal = { companyId: 'empresa-b', userId: 'u2', role: 'owner' }

/** Monta um corpo `multipart/form-data` de verdade com o `FormData`/`Request` nativos do Node. */
async function multipart(
  campos: Record<string, string>,
  arquivo?: { bytes: Buffer; nome: string; contentType: string },
): Promise<{ contentType: string; payload: Buffer }> {
  const fd = new FormData()
  for (const [chave, valor] of Object.entries(campos)) fd.append(chave, valor)
  if (arquivo !== undefined) {
    fd.append(
      'file',
      new Blob([Uint8Array.from(arquivo.bytes)], { type: arquivo.contentType }),
      arquivo.nome,
    )
  }
  const req = new Request('http://local/anexos', { method: 'POST', body: fd })
  return {
    contentType: req.headers.get('content-type')!,
    payload: Buffer.from(await req.arrayBuffer()),
  }
}

type Deps = { attachments: InMemoryAttachmentRepository; files: InMemoryFileStore }

async function buildApp(principal: AuthenticatedPrincipal, deps?: Deps) {
  const app = Fastify({ logger: false })
  registerErrorHandler(app)
  await registerRateLimit(app)
  await registerMultipart(app)
  app.addHook('onRequest', async (request) => {
    request.principal = principal
  })
  registerAnexosRoutes(
    app,
    deps ?? { attachments: new InMemoryAttachmentRepository(), files: new InMemoryFileStore() },
  )
  return app
}

let app: FastifyInstance
afterEach(async () => {
  await app?.close()
})

describe('anexo generico — DEC-030', () => {
  it('sobe e baixa um arquivo, com o mesmo content-type', async () => {
    app = await buildApp(EMPRESA_A)
    const bytes = Buffer.from('conteudo da foto')
    const { contentType, payload } = await multipart(
      { entityType: 'product', entityId: 'prod-1' },
      {
        bytes,
        nome: 'foto.png',
        contentType: 'image/png',
      },
    )

    const subida = await app.inject({
      method: 'POST',
      url: '/anexos',
      headers: { 'content-type': contentType },
      payload,
    })
    expect(subida.statusCode).toBe(201)
    const ref = subida.json() as { id: string; contentType: string; byteSize: number }
    expect(ref).toMatchObject({ contentType: 'image/png', byteSize: bytes.byteLength })

    const baixada = await app.inject({ method: 'GET', url: `/anexos/${ref.id}` })
    expect(baixada.statusCode).toBe(200)
    expect(baixada.headers['content-type']).toContain('image/png')
    expect(baixada.rawPayload).toEqual(bytes)
  })

  it('recusa tipo de arquivo fora da allow-list da entidade', async () => {
    app = await buildApp(EMPRESA_A)
    const { contentType, payload } = await multipart(
      { entityType: 'product', entityId: 'prod-1' },
      {
        bytes: Buffer.from('não é imagem'),
        nome: 'script.js',
        contentType: 'application/javascript',
      },
    )

    const resposta = await app.inject({
      method: 'POST',
      url: '/anexos',
      headers: { 'content-type': contentType },
      payload,
    })
    expect(resposta.statusCode).toBe(400)
  })

  it('PDF passa para chamado, mas nao para produto', async () => {
    app = await buildApp(EMPRESA_A)
    const pdf = { bytes: Buffer.from('%PDF-1.4'), nome: 'nota.pdf', contentType: 'application/pdf' }

    const paraChamado = await multipart({ entityType: 'ticket', entityId: 'tkt-1' }, pdf)
    const respostaChamado = await app.inject({
      method: 'POST',
      url: '/anexos',
      headers: { 'content-type': paraChamado.contentType },
      payload: paraChamado.payload,
    })
    expect(respostaChamado.statusCode).toBe(201)

    const paraProduto = await multipart({ entityType: 'product', entityId: 'prod-1' }, pdf)
    const respostaProduto = await app.inject({
      method: 'POST',
      url: '/anexos',
      headers: { 'content-type': paraProduto.contentType },
      payload: paraProduto.payload,
    })
    expect(respostaProduto.statusCode).toBe(400)
  })

  it('sem arquivo: 400, nao 500', async () => {
    app = await buildApp(EMPRESA_A)
    const { contentType, payload } = await multipart({ entityType: 'product', entityId: 'prod-1' })

    const resposta = await app.inject({
      method: 'POST',
      url: '/anexos',
      headers: { 'content-type': contentType },
      payload,
    })
    expect(resposta.statusCode).toBe(400)
  })

  it('empresa B nao baixa anexo da empresa A — 404, nao 403', async () => {
    /* MESMO par de adapters para as duas apps: a prova e que a rota, atras de
       um repositorio compartilhado, so devolve o anexo para quem o gravou —
       o isolamento de verdade por RLS fica provado em `attachments-repository.test.ts`,
       este teste cobre so o fio da rota ate o caso de uso. */
    const deps = { attachments: new InMemoryAttachmentRepository(), files: new InMemoryFileStore() }
    const appA = await buildApp(EMPRESA_A, deps)
    const { contentType, payload } = await multipart(
      { entityType: 'product', entityId: 'prod-1' },
      {
        bytes: Buffer.from('segredo da A'),
        nome: 'foto.png',
        contentType: 'image/png',
      },
    )
    const subida = await appA.inject({
      method: 'POST',
      url: '/anexos',
      headers: { 'content-type': contentType },
      payload,
    })
    const id = (subida.json() as { id: string }).id
    await appA.close()

    app = await buildApp(EMPRESA_B, deps)
    const baixada = await app.inject({ method: 'GET', url: `/anexos/${id}` })
    expect(baixada.statusCode).toBe(404)
  })
})
