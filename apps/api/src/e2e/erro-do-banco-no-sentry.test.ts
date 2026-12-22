import { getClient } from '@na-regua/db'
import { createErrorReporter } from '@na-regua/observability/node'
import { createCapturingTransport, FAKE_DSN } from '@na-regua/observability/test-support'
import Fastify from 'fastify'
import { describe, expect, it } from 'vitest'
import { registerErrorHandler } from '../plugins/error-handler.js'
import { registerErrorReporting } from '../plugins/error-reporting.js'

/**
 * O erro que o Postgres de verdade devolve, pelo driver de verdade — spec 014,
 * Historia 1, cenario 4. A mensagem, o `detail` e os parametros citam a pessoa;
 * um erro montado a mao no teste provaria so o que a gente lembrou de imitar.
 */

const DATABASE_URL = process.env.DATABASE_URL

describe.skipIf(!DATABASE_URL)('erro do banco a caminho do Sentry', () => {
  it('sai o codigo e a restricao, e nunca o valor da linha', async () => {
    const sentry = createCapturingTransport()
    const { reporter } = await createErrorReporter({
      service: 'api',
      dsn: FAKE_DSN,
      environment: 'staging',
      release: undefined,
      transport: sentry.transport,
    })
    const app = Fastify({ logger: false })
    registerErrorReporting(app, reporter)
    registerErrorHandler(app)

    let original: unknown
    app.get('/customers', async () => {
      try {
        await getClient(DATABASE_URL!).begin(async (tx) => {
          await tx`CREATE TEMP TABLE sentry_probe (email text CONSTRAINT sentry_probe_email_key UNIQUE, cpf text) ON COMMIT DROP`
          await tx`INSERT INTO sentry_probe VALUES (${'maria@exemplo.com.br'}, ${'52998224725'})`
          await tx`INSERT INTO sentry_probe VALUES (${'maria@exemplo.com.br'}, ${'52998224725'})`
        })
      } catch (error) {
        original = error
        throw error
      }
    })

    const response = await app.inject({ method: 'GET', url: '/customers' })
    await reporter.flush(1_000)
    await app.close()

    expect(response.statusCode).toBe(500)
    /* O driver cita mesmo a pessoa; se um dia parar, este teste nao prova nada. */
    expect((original as { detail?: string }).detail).toContain('maria@exemplo.com.br')

    expect(sentry.events()[0]?.exception.values[0]).toMatchObject({
      type: 'PostgresError',
      value: 'sqlstate=23505 table=sentry_probe constraint=sentry_probe_email_key',
    })
    expect(sentry.envelopes.join('')).not.toMatch(/maria|exemplo|529982/i)
  })
})
