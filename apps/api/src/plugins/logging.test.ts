import Fastify, { type FastifyInstance } from 'fastify'
import type { IncomingMessage } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import {
  REQUEST_ID_HEADER,
  buildLoggerOptions,
  generateRequestId,
  registerLogging,
  urlSemDado,
} from './logging.js'

/** Requisicao minima: `generateRequestId` so olha os cabecalhos. */
function req(headers: Record<string, unknown>): IncomingMessage {
  return { headers } as unknown as IncomingMessage
}

describe('generateRequestId', () => {
  it('reaproveita o id de quem chamou, para a operacao ser seguivel', () => {
    const doChamador = '73736f74-6791-46d8-b354-56c3890272b7'

    expect(generateRequestId(req({ [REQUEST_ID_HEADER]: doChamador }))).toBe(doChamador)
  })

  it('gera um id quando nao veio nenhum', () => {
    const id = generateRequestId(req({}))

    expect(id).toMatch(/^[0-9a-f-]{36}$/)
  })

  /*
   * Aceitar o cabecalho cru deixaria qualquer cliente escrever no nosso log.
   * Quebra de linha e o caso grave: forja uma entrada inteira.
   */
  it.each([
    ['linha\nfalsa', 'quebra de linha'],
    ['tem espaco', 'espaco'],
    ['{"json":true}', 'caractere de estrutura'],
    ['x'.repeat(65), 'longo demais'],
    ['529.982.247-25', 'CPF — RNF-034'],
    ['11987654321', 'telefone — RNF-034'],
    ['maria.souza', 'nome — RNF-034'],
    ['', 'vazio'],
    ['   ', 'so espaco'],
  ])('descarta %j (%s) e gera um proprio', (valor, _motivo) => {
    const id = generateRequestId(req({ [REQUEST_ID_HEADER]: valor }))

    expect(id).not.toBe(valor)
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('descarta cabecalho repetido, que chega como array', () => {
    const id = generateRequestId(req({ [REQUEST_ID_HEADER]: ['a', 'b'] }))

    expect(id).toMatch(/^[0-9a-f-]{36}$/)
  })
})

describe('buildLoggerOptions', () => {
  it('esconde credencial de cabecalho', () => {
    const { redact } = buildLoggerOptions('info')

    expect(redact.paths).toContain('req.headers.authorization')
    expect(redact.paths).toContain('req.headers.cookie')
    expect(redact.censor).toBe('[oculto]')
  })

  it.each(['*.cpf', '*.email', '*.telefone', '*.password', '*.token'])(
    'esconde %s — RNF-034',
    (caminho) => {
      expect(buildLoggerOptions('info').redact.paths).toContain(caminho)
    },
  )
})

describe('urlSemDado', () => {
  it.each([
    ['/clientes?busca=Maria%20Souza&page=2', '/clientes?busca=***&page=2'],
    ['/redefinir?token=abc.def', '/redefinir?token=***'],
    ['/webhooks/whatsapp?hub.verify_token=segredo&hub.challenge=123456', undefined],
    ['/clientes?documento=52998224725', '/clientes?documento=***'],
    [
      '/relatorios?from=2026-12-01&to=2026-12-22&mes=2026-12',
      '/relatorios?from=2026-12-01&to=2026-12-22&mes=2026-12',
    ],
    ['/vendas?cliente=73736f74-6791-46d8-b354-56c3890272b7&abertas=true', 'igual'],
    ['/vendas/73736f74-6791-46d8-b354-56c3890272b7', 'igual'],
    ['/x?semvalor', 'igual'],
  ])('%s', (url, esperado) => {
    const saida = urlSemDado(url)
    if (esperado === undefined) expect(saida).not.toMatch(/segredo|123456/)
    else expect(saida).toBe(esperado === 'igual' ? url : esperado)
  })
})

let app: FastifyInstance

/* A varredura que a RNF-034 pede, no log de verdade: o que o pino ESCREVE, e
   nao a configuracao que demos a ele. */
describe('o que chega ao log', () => {
  it('nao leva o que foi digitado na busca nem o valor da linha que falhou', async () => {
    const linhas: string[] = []
    app = Fastify({
      logger: { ...buildLoggerOptions('info'), stream: { write: (l: string) => linhas.push(l) } },
      genReqId: generateRequestId,
    })
    registerLogging(app)
    app.get('/clientes', async (request) => {
      const erro = Object.assign(new Error('duplicate key value violates "customers_email"'), {
        code: '23505',
        detail: 'Key (email)=(maria@loja.com.br) already exists.',
        parameters: ['Maria'],
        query: "select 'Maria'",
      })
      request.log.error({ err: erro }, 'erro nao tratado')
      return { ok: true }
    })

    await app.inject({ method: 'GET', url: '/clientes?busca=Maria%20Souza&page=2' })

    const log = linhas.join('')
    expect(log).not.toMatch(/maria/i)
    /* O que resolve o chamado continua la. */
    expect(log).toContain('/clientes?busca=***&page=2')
    expect(log).toContain('customers_email')
    expect(log).toContain('23505')
    expect(log).toContain('"method":"GET"')
    expect(log).toContain('"remoteAddress"')
  })
})

afterEach(async () => {
  await app?.close()
})

describe('requestId na resposta', () => {
  it('devolve o cabecalho para o suporte correlacionar com o log', async () => {
    app = Fastify({ logger: false, genReqId: generateRequestId })
    registerLogging(app)
    app.get('/x', async () => ({ ok: true }))

    const res = await app.inject({ method: 'GET', url: '/x' })

    expect(res.headers[REQUEST_ID_HEADER]).toBeTruthy()
  })

  it('devolve o mesmo id que recebeu', async () => {
    app = Fastify({ logger: false, genReqId: generateRequestId })
    registerLogging(app)
    app.get('/x', async () => ({ ok: true }))

    const res = await app.inject({
      method: 'GET',
      url: '/x',
      headers: { [REQUEST_ID_HEADER]: '73736f74-6791-46d8-b354-56c3890272b7' },
    })

    expect(res.headers[REQUEST_ID_HEADER]).toBe('73736f74-6791-46d8-b354-56c3890272b7')
  })
})
