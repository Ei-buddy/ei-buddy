import { randomBytes } from 'node:crypto'
import type { ServiceInvoiceCheck } from '@na-regua/core'
import type { ErrorReporter } from '@na-regua/observability'
import { createErrorReporter } from '@na-regua/observability/node'
import { createCapturingTransport, FAKE_DSN } from '@na-regua/observability/test-support'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterEach, describe, expect, it } from 'vitest'
import { segredoDoGatilho } from '../gatilho-da-nfse.js'
import { registerErrorHandler } from '../plugins/error-handler.js'
import { registerErrorReporting } from '../plugins/error-reporting.js'
import { type FocusWebhookDeps, registerFocusWebhookRoutes } from './focus-webhook.js'

/**
 * Aviso da Focus sobre a NFS-e, pelo ciclo real do Fastify — NR-245.
 *
 * O que importa provar: que so o segredo da PROPRIA empresa passa, que o corpo
 * nunca vira estado (so vira consulta avulsa) e que os codigos de resposta
 * fazem a Focus reenviar so quando reenviar adianta.
 */

const CHAVE = randomBytes(32)
const EMPRESA = '11111111-1111-4111-8111-111111111111'
const OUTRA = '22222222-2222-4222-8222-222222222222'
const VENDA = '3f2b8c1a-9d4e-4f6a-8b7c-0123456789ab'
const REF = `${VENDA.replace(/-/g, '')}nfse`

let app: FastifyInstance
afterEach(async () => {
  await app?.close()
})

async function montar(deps?: Partial<FocusWebhookDeps> | null, reporter?: ErrorReporter) {
  const consultas: ServiceInvoiceCheck[] = []
  const a = Fastify({ logger: false })
  if (reporter !== undefined) registerErrorReporting(a, reporter)
  registerErrorHandler(a)
  registerFocusWebhookRoutes(
    a,
    deps === null
      ? undefined
      : {
          chave: CHAVE,
          consultarAgora: async (c) => {
            consultas.push(c)
          },
          ...deps,
        },
  )
  app = a
  return { consultas }
}

const avisar = (empresa: string, corpo: unknown, autorizacao?: string) =>
  app.inject({
    method: 'POST',
    url: `/webhooks/focus/nfsen/${empresa}`,
    headers: autorizacao === undefined ? {} : { authorization: autorizacao },
    payload: corpo as Record<string, unknown>,
  })

describe('aviso da Focus — NR-245', () => {
  it('segredo certo: enfileira a consulta avulsa da venda e responde 202', async () => {
    const { consultas } = await montar()
    const r = await avisar(
      EMPRESA,
      { ref: REF, status: 'autorizado', numero: '999' },
      segredoDoGatilho(CHAVE, EMPRESA),
    )

    expect(r.statusCode).toBe(202)
    expect(consultas).toEqual([{ companyId: EMPRESA, saleId: VENDA, checks: 0, oneOff: true }])
  })

  it('o corpo nao vira estado: so o ref e lido, o "autorizado" do aviso e ignorado', async () => {
    const { consultas } = await montar()
    await avisar(
      EMPRESA,
      { ref: REF, status: 'autorizado', chave_nfse: '1'.repeat(50) },
      segredoDoGatilho(CHAVE, EMPRESA),
    )
    expect(Object.keys(consultas[0]!).sort()).toEqual(['checks', 'companyId', 'oneOff', 'saleId'])
  })

  it('sem segredo, ou com o de outra empresa: 401 e nada enfileirado', async () => {
    const { consultas } = await montar()

    expect((await avisar(EMPRESA, { ref: REF })).statusCode).toBe(401)
    expect((await avisar(EMPRESA, { ref: REF }, segredoDoGatilho(CHAVE, OUTRA))).statusCode).toBe(
      401,
    )
    expect(
      (await avisar(EMPRESA, { ref: REF }, segredoDoGatilho(randomBytes(32), EMPRESA))).statusCode,
    ).toBe(401)
    expect(consultas).toHaveLength(0)
  })

  it('referencia que nao e de NFS-e nossa: 200 sem enfileirar, para a Focus nao reenviar', async () => {
    const { consultas } = await montar()
    const r = await avisar(EMPRESA, { ref: 'outra-coisa' }, segredoDoGatilho(CHAVE, EMPRESA))
    expect(r.statusCode).toBe(200)
    expect(consultas).toHaveLength(0)
  })

  it('empresa que nao e UUID: 404, antes de conferir qualquer coisa', async () => {
    const { consultas } = await montar()
    const r = await avisar('nao-e-uuid', { ref: REF }, 'x')
    expect(r.statusCode).toBe(404)
    expect(consultas).toHaveLength(0)
  })

  it('fila fora do ar: 503, e o reenvio da Focus faz o papel de nova tentativa', async () => {
    const sentry = createCapturingTransport()
    const { reporter } = await createErrorReporter({
      service: 'api',
      dsn: FAKE_DSN,
      environment: 'staging',
      release: undefined,
      transport: sentry.transport,
    })
    await montar(
      {
        consultarAgora: async () => {
          throw new Error('redis fora')
        },
      },
      reporter,
    )
    const r = await avisar(EMPRESA, { ref: REF }, segredoDoGatilho(CHAVE, EMPRESA))
    await reporter.flush(1_000)

    expect(r.statusCode).toBe(503)
    /* A rota respondeu sozinha: sem relatar, o time nao saberia. A rota modelo
       nao leva o id da empresa que veio na URL. */
    expect(sentry.events()[0]?.transaction).toBe('POST /webhooks/focus/nfsen/:companyId')
  })

  it('servidor sem chave de segredos: 503, e nao 404', async () => {
    await montar(null)
    const r = await avisar(EMPRESA, { ref: REF }, 'qualquer')
    expect(r.statusCode).toBe(503)
  })
})
