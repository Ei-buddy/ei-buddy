import type { AmbienteFiscal, InvoiceIssueResult } from '@na-regua/contracts'
import type { SituacaoDaNfce } from '@na-regua/core'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterEach, describe, expect, it } from 'vitest'
import { registerErrorHandler } from '../plugins/error-handler.js'
import type { AuthenticatedPrincipal } from '../plugins/execution-context.js'
import { registerRateLimit } from '../plugins/rate-limit.js'
import { type EmissaoDeps, registerEmissaoRoutes } from './fiscal.js'

/**
 * A rota do estado da nota — RF-054, NR-264.
 *
 * O que se prova aqui e o que a tela recebe: o ambiente vai junto em QUALQUER
 * estado, porque "autorizada" sozinha, em homologacao, e meia verdade.
 */

const PRINCIPAL: AuthenticatedPrincipal = {
  companyId: 'empresa-1',
  userId: 'usuario-1',
  role: 'owner',
}

const AUTORIZADA: InvoiceIssueResult = {
  status: 'authorized',
  accessKey: '4'.repeat(44),
  number: 12,
  series: 1,
  danfeUrl: 'https://focus.invalid/danfe/1.html',
  xml: '',
  issuedAt: '2026-12-22T12:00:00.000Z',
}

let app: FastifyInstance

afterEach(async () => {
  await app?.close()
})

async function montar(
  ambiente: AmbienteFiscal,
  nota?: InvoiceIssueResult,
  situacao?: SituacaoDaNfce,
) {
  const naoUsado = async () => {
    throw new Error('nao usado neste teste')
  }
  const deps: EmissaoDeps = {
    ambiente,
    sales: { forInvoice: naoUsado },
    queue: { enqueue: naoUsado },
    store: {
      findBySale: async () => (nota === undefined ? undefined : { resultado: nota }),
      listContingency: async () => [],
      markAuthorized: naoUsado,
      situationOf: async () => situacao,
      discardRejected: naoUsado,
    },
    invoices: { issue: naoUsado, consult: naoUsado, cancel: naoUsado },
    audit: { record: naoUsado },
  }
  app = Fastify({ logger: false })
  registerErrorHandler(app)
  await registerRateLimit(app)
  app.addHook('onRequest', async (request) => {
    request.principal = PRINCIPAL
  })
  registerEmissaoRoutes(app, deps)
}

describe('GET /vendas/:id/nota — NR-264', () => {
  it.each(['homologacao', 'producao'] as const)(
    'a nota autorizada diz que saiu em %s',
    async (ambiente) => {
      await montar(ambiente, AUTORIZADA)
      const r = await app.inject({ method: 'GET', url: '/vendas/venda-1/nota' })
      expect(r.statusCode).toBe(200)
      expect(r.json()).toMatchObject({ status: 'authorized', number: 12, environment: ambiente })
    },
  )

  it('cancelada diz que foi cancelada: a venda nao tem segunda nota — NR-265', async () => {
    await montar('producao', undefined, { status: 'cancelled' })
    const r = await app.inject({ method: 'GET', url: '/vendas/venda-1/nota' })
    expect(r.json()).toEqual({ status: 'cancelled', environment: 'producao' })
  })

  it('sem nota, segue "pending", com o ambiente', async () => {
    await montar('homologacao')
    const r = await app.inject({ method: 'GET', url: '/vendas/venda-1/nota' })
    expect(r.json()).toEqual({ status: 'pending', environment: 'homologacao' })
  })
})
