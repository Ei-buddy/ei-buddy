import { InMemoryFiles, InMemoryFileStorage } from '@na-regua/core'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { registerErrorHandler } from '../plugins/error-handler.js'
import type { AuthenticatedPrincipal } from '../plugins/execution-context.js'
import { registerRateLimit } from '../plugins/rate-limit.js'
import { registerArquivosRoutes } from './arquivos.js'

/**
 * Enviar e abrir arquivo — NR-285. As regras ficam em `core`; aqui, o que so a
 * borda faz: ler o corpo binario, recusar com frase que a pessoa entende e
 * devolver sem deixar o navegador interpretar.
 */

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(50),
])
const PDF = Buffer.from('%PDF-1.7\nconteudo')

let app: FastifyInstance
let principal: AuthenticatedPrincipal | null

beforeEach(async () => {
  principal = { companyId: 'empresa-1', userId: 'usuario-1', role: 'owner' }
  app = Fastify({ logger: false })
  registerErrorHandler(app)
  await registerRateLimit(app)
  app.addHook('onRequest', async (request) => {
    if (principal !== null) request.principal = principal
  })
  /* Uma rota de JSON qualquer, para provar que ela nao passa a aceitar binario. */
  app.post('/json', async (request) => ({ corpo: typeof request.body }))
  let n = 0
  registerArquivosRoutes(app, {
    files: new InMemoryFiles(),
    storage: new InMemoryFileStorage(),
    newId: () => `arq-${(n += 1)}`,
  })
  await app.ready()
})

afterEach(() => app.close())

const enviar = (payload: Buffer, tipo: string, nome = 'print.png', purpose = 'ticket') =>
  app.inject({
    method: 'POST',
    url: `/arquivos?purpose=${purpose}&fileName=${encodeURIComponent(nome)}`,
    headers: { 'content-type': tipo },
    payload,
  })

const mensagem = (r: { json: () => { error: { message: string } } }) => r.json().error.message

describe('POST /arquivos', () => {
  it('guarda o corpo como veio e devolve o id', async () => {
    const r = await enviar(PNG, 'image/png', 'tela com erro.png')
    expect(r.statusCode).toBe(201)
    expect(r.json()).toEqual({
      id: 'arq-1',
      fileName: 'tela com erro.png',
      contentType: 'image/png',
      byteSize: PNG.length,
    })
    const aberto = await app.inject({ url: '/arquivos/arq-1' })
    expect(aberto.rawPayload.equals(PNG)).toBe(true)
  })

  /* O tipo declarado e so o que quem enviou diz: vale o conteudo. */
  it('guarda o tipo do conteudo, e nao o declarado', async () => {
    const r = await enviar(PDF, 'image/png', 'nota.pdf')
    expect(r.json().contentType).toBe('application/pdf')
  })

  it.each([
    ['tipo que nao aceita', Buffer.from('MZ'), 'application/x-msdownload', 'Envie uma imagem'],
    ['HTML dizendo que e JPG', Buffer.from('<html>'), 'image/jpeg', 'O anexo precisa ser'],
    ['arquivo grande demais', Buffer.alloc(5 * 1024 * 1024 + 1), 'image/png', 'passa de 5 MB'],
    ['arquivo vazio', Buffer.alloc(0), 'image/png', 'chegou vazio'],
  ])('recusa %s com uma frase', async (_nome, corpo, tipo, frase) => {
    const r = await enviar(corpo, tipo)
    expect(r.statusCode).toBe(400)
    expect(mensagem(r)).toContain(frase)
  })

  it('exige finalidade conhecida e nome', async () => {
    expect((await enviar(PNG, 'image/png', 'a.png', 'outra')).statusCode).toBe(400)
    expect((await enviar(PNG, 'image/png', ' ')).statusCode).toBe(400)
  })

  it('a rota de JSON continua recusando imagem', async () => {
    const r = await app.inject({
      method: 'POST',
      url: '/json',
      headers: { 'content-type': 'image/png' },
      payload: PNG,
    })
    expect(r.statusCode).toBe(400)
  })

  it('sem sessao, 401', async () => {
    principal = null
    expect((await enviar(PNG, 'image/png')).statusCode).toBe(401)
    expect((await app.inject({ url: '/arquivos/arq-1' })).statusCode).toBe(401)
  })
})

describe('GET /arquivos/:id', () => {
  it('nao deixa o navegador interpretar, e guarda so para quem pediu', async () => {
    await enviar(PNG, 'image/png', 'promoção.png')
    const { headers } = await app.inject({ url: '/arquivos/arq-1' })
    expect(headers).toMatchObject({
      'content-type': 'image/png',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
      'cache-control': 'private, max-age=31536000, immutable',
      'content-disposition': "inline; filename*=UTF-8''promo%C3%A7%C3%A3o.png",
    })
  })

  it('PDF vai como download', async () => {
    await enviar(PDF, 'application/pdf', 'nota.pdf')
    const { headers } = await app.inject({ url: '/arquivos/arq-1' })
    expect(headers['content-disposition']).toMatch(/^attachment;/)
  })

  it('arquivo de outra loja nao existe', async () => {
    await enviar(PNG, 'image/png')
    principal = { companyId: 'empresa-2', userId: 'usuario-2', role: 'owner' }
    expect((await app.inject({ url: '/arquivos/arq-1' })).statusCode).toBe(404)
  })
})
