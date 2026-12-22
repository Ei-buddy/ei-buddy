import { InMemoryReceivables } from '@na-regua/core'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterEach, describe, expect, it } from 'vitest'
import { registerErrorHandler } from '../plugins/error-handler.js'
import type { AuthenticatedPrincipal } from '../plugins/execution-context.js'
import { registerRateLimit } from '../plugins/rate-limit.js'
import { registerCobrancasRoutes } from './cobrancas.js'

const DONO: AuthenticatedPrincipal = { companyId: 'emp-1', userId: 'usr-1', role: 'owner' }

let app: FastifyInstance

afterEach(async () => {
  await app?.close()
})

async function subir(principal: AuthenticatedPrincipal | null = DONO, autorizou = true) {
  const receivables = new InMemoryReceivables()
  const cliente = { id: 'cli-1', name: 'Joana', phone: '11988887777' }
  const titulo = receivables.adicionar('emp-1', {
    dueDate: '2026-12-01',
    customerId: cliente.id,
    description: 'Fiado',
    amountCents: 5_000,
  })

  app = Fastify({ logger: false })
  registerErrorHandler(app)
  await registerRateLimit(app)
  app.addHook('onRequest', async (request) => {
    if (principal !== null) request.principal = principal
  })
  registerCobrancasRoutes(app, {
    receivables,
    customers: {
      findById: async (_empresa, id) => (id === cliente.id ? cliente : undefined) as never,
    },
    chargeLog: receivables,
    consents: { of: async () => ({ optedInAt: autorizou ? new Date() : null, optedOutAt: null }) },
    companies: { findById: async () => ({ tradeName: 'Mercado Silva' }) as never },
  })
  return { cliente, titulo, receivables }
}

describe('cobrar pelo WhatsApp da loja — US-033', () => {
  it('mostra a mensagem sem marcar como cobrado; o registro e outro pedido', async () => {
    const c = await subir()

    const rascunho = await app.inject({
      method: 'GET',
      url: `/clientes/${c.cliente.id}/cobranca?titulo=${c.titulo.id}`,
    })
    expect(rascunho.statusCode).toBe(200)
    expect(rascunho.json()).toMatchObject({
      phone: '11988887777',
      receivableIds: [c.titulo.id],
      lastChargedAt: null,
    })
    expect(rascunho.json().text).toContain('Quem fala é Mercado Silva.')

    const [antes] = await c.receivables.list('emp-1', { status: ['open'] })
    expect(antes?.lastChargedAt).toBeNull()

    const registro = await app.inject({
      method: 'POST',
      url: `/clientes/${c.cliente.id}/cobrancas`,
      payload: { receivableIds: rascunho.json().receivableIds },
    })
    expect(registro.statusCode).toBe(201)
    expect(registro.json()).toMatchObject({ lastChargeChannel: 'whatsapp_loja' })

    const [depois] = await c.receivables.list('emp-1', { status: ['open'] })
    expect(depois?.lastChargedAt).toBe(registro.json().lastChargedAt)
  })

  it('sem consentimento responde 403 com o que fazer — RF-070', async () => {
    const c = await subir(DONO, false)
    const r = await app.inject({ method: 'GET', url: `/clientes/${c.cliente.id}/cobranca` })
    expect(r.statusCode).toBe(403)
    expect(r.json().error.message).toMatch(/ficha do cliente/)
  })

  it('sem sessao, corpo vazio e campo a mais nao passam', async () => {
    const semSessao = await subir(null)
    const url = `/clientes/${semSessao.cliente.id}/cobrancas`
    expect((await app.inject({ method: 'GET', url: url.slice(0, -1) })).statusCode).toBe(401)
    await app.close()

    const c = await subir()
    const rota = `/clientes/${c.cliente.id}/cobrancas`
    for (const payload of [{ receivableIds: [] }, { receivableIds: ['a'], channel: 'pombo' }]) {
      expect((await app.inject({ method: 'POST', url: rota, payload })).statusCode).toBe(400)
    }
  })
})
