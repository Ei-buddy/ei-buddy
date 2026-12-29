import { randomUUID } from 'node:crypto'
import { createAgentRuntime, FRASE_DE_FALHA, InterruptedTurnError } from '@na-regua/agent'
import { AppError } from '@na-regua/core'
import { ErroDeIntegracao } from '@na-regua/contracts'
import { createErrorReporter } from '@na-regua/observability/node'
import {
  createBrokenTransport,
  createCapturingTransport,
  FAKE_DSN,
} from '@na-regua/observability/test-support'
import { ReceivingAccountMissingError } from '@na-regua/payments'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerErrorHandler } from './error-handler.js'
import { registerAgentRoutes } from '../routes/agent.js'
import {
  agentFailureReporter,
  paymentLinkFailureLog,
  registerErrorReporting,
} from './error-reporting.js'
import {
  buildLoggerOptions,
  generateRequestId,
  registerLogging,
  REQUEST_ID_HEADER,
} from './logging.js'

/**
 * Do pedido HTTP ate os bytes que chegariam ao Sentry — spec 014, NR-401.
 *
 * A api e a de verdade (mesmo log, mesmo tratamento de erro) e o SDK tambem: so
 * a rede e falsa. O que se confere e o que SAIU.
 */

const COMPANY_ID = randomUUID()
const USER_ID = randomUUID()

/** Inventados. */
const CPF = '529.982.247-25'
const PHONE = '11987654321'
const EMAIL = 'maria.souza@exemplo.com.br'
const NAME = 'Maria Souza'
const AMOUNT = '1.234,56'
const ANY_PERSONAL = /529\.?982|98765|maria|souza|exemplo\.com|1\.?234[,.]56|123456/i

type Payload = { cpf: string; phone: string; email: string; name: string; amount: string }
const PERSONAL: Payload = { cpf: CPF, phone: PHONE, email: EMAIL, name: NAME, amount: AMOUNT }

let app: FastifyInstance

afterEach(async () => {
  await app?.close()
})

/** O erro do provedor carrega a conversa e a chave junto. */
class ProviderError extends Error {
  readonly statusCode = 401
  readonly requestBodyValues: unknown
  constructor(conversation: string) {
    super(`Incorrect API key provided: sk-segredo. ${conversation}`)
    this.requestBodyValues = { conversation }
  }
}
const modelIsDown = (conversation: string) =>
  new InterruptedTurnError(
    {
      model: 'openai/gpt-6-luna',
      steps: 0,
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      isComplete: true,
    },
    new ProviderError(conversation),
  )

async function buildApp(transport = createCapturingTransport().transport) {
  const { reporter } = await createErrorReporter({
    service: 'api',
    dsn: FAKE_DSN,
    environment: 'staging',
    release: '0d7df384',
    transport,
  })
  const logLines: string[] = []
  app = Fastify({
    logger: {
      ...buildLoggerOptions('info'),
      stream: { write: (line: string) => logLines.push(line) },
    },
    genReqId: generateRequestId,
  })
  registerLogging(app)
  registerErrorReporting(app, reporter)
  registerErrorHandler(app)

  app.addHook('onRequest', async (request) => {
    if (request.headers.authorization === undefined) return
    request.principal = {
      companyId: COMPANY_ID,
      userId: USER_ID,
      role: 'owner',
    } as NonNullable<typeof request.principal>
  })

  app.post<{ Params: { id: string }; Body: Payload; Querystring: { busca: string } }>(
    '/customers/:id/charges',
    async (request) => {
      const { name, email, cpf, phone, amount } = request.body
      throw Object.assign(
        new Error(`${name} (${cpf}, ${phone}, ${email}) deve ${amount}; ${request.query.busca}`),
        {
          code: '23505',
          detail: `Key (email)=(${email}) already exists.`,
          where: `COPY customers, line 1: "${name}"`,
          query: `insert into customers values ('${cpf}')`,
          parameters: [name, phone, amount],
          table_name: 'customers',
          constraint_name: 'customers_email_key',
          request: { body: request.body, headers: request.headers },
          cause: new Error(`resposta do provedor: ${JSON.stringify(request.body)}`),
        },
      )
    },
  )
  app.get('/explode', async () => {
    throw new Error('relation "users" does not exist')
  })
  app.get('/not-found', async () => {
    throw AppError.notFound(`${NAME} não encontrado.`)
  })
  app.get('/forbidden', async () => {
    throw AppError.forbidden()
  })
  app.get('/invalid', async () => {
    throw AppError.validation('Confira os campos.', [])
  })
  registerAgentRoutes(app, {
    runtime: createAgentRuntime({
      brain: { conversar: async ({ texto }) => Promise.reject(modelIsDown(texto)) },
      reportFailure: agentFailureReporter(reporter),
    }),
  })
  app.get('/malformed-id', async () => {
    throw Object.assign(new Error('invalid input syntax for type uuid'), { code: '22P02' })
  })

  const flush = () => reporter.flush(1_000)
  return { app, flush, logLines }
}

describe('erro inesperado', () => {
  it('chega com o mesmo requestId da resposta e do log, e com a rota modelo', async () => {
    const sentry = createCapturingTransport()
    const { flush, logLines } = await buildApp(sentry.transport)
    const response = await app.inject({
      method: 'POST',
      url: `/customers/${randomUUID()}/charges?busca=x`,
      headers: { authorization: 'Bearer x' },
      payload: PERSONAL,
    })
    await flush()

    const { requestId } = response.json<{ requestId: string }>()
    expect(response.statusCode).toBe(500)
    expect(response.headers[REQUEST_ID_HEADER]).toBe(requestId)
    expect(
      logLines
        .map((line) => JSON.parse(line) as { msg: string; reqId: string })
        .find(({ msg }) => msg === 'erro nao tratado')?.reqId,
    ).toBe(requestId)

    expect(sentry.events()).toHaveLength(1)
    expect(sentry.events()[0]).toMatchObject({
      release: '0d7df384',
      environment: 'staging',
      transaction: 'POST /customers/:id/charges',
      user: { id: USER_ID },
      tags: {
        service: 'api',
        route: '/customers/:id/charges',
        method: 'POST',
        requestId,
        companyId: COMPANY_ID,
      },
    })
  })

  it('antes do login vai sem empresa nem usuario', async () => {
    const sentry = createCapturingTransport()
    const { flush } = await buildApp(sentry.transport)
    await app.inject({ method: 'GET', url: '/explode' })
    await flush()

    const [event] = sentry.events()
    expect(event?.tags.route).toBe('/explode')
    expect(event?.tags).not.toHaveProperty('companyId')
    expect(event).not.toHaveProperty('user')
  })
})

/* A dona recebe 200 com uma frase: nada aqui passa pelo `error-handler`. */
describe('assistente fora do ar', () => {
  it('chega ao Sentry com a loja e o turno, sem a conversa nem a chave', async () => {
    const sentry = createCapturingTransport()
    const { flush } = await buildApp(sentry.transport)
    const response = await app.inject({
      method: 'POST',
      url: '/agent/messages',
      headers: { authorization: 'Bearer x' },
      payload: { text: `quanto ${NAME} me deve? CPF ${CPF}, ${PHONE}` },
    })
    await flush()

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ kind: 'answer', text: FRASE_DE_FALHA })
    expect(sentry.events()).toHaveLength(1)
    expect(sentry.events()[0]).toMatchObject({
      transaction: 'POST /agent/messages',
      user: { id: USER_ID },
      tags: {
        route: '/agent/messages',
        requestId: response.headers[REQUEST_ID_HEADER],
        companyId: COMPANY_ID,
      },
    })
    const everythingSent = sentry.envelopes.join('\n')
    expect(everythingSent).toContain('ProviderError')
    expect(everythingSent).toContain('code=HTTP_401')
    expect(everythingSent).not.toMatch(ANY_PERSONAL)
    expect(everythingSent).not.toMatch(/sk-segredo|quanto/)
  })
})

/* Este teste bloqueia o merge — spec 014, Testing Decisions. */
describe('dado pessoal nao sai', () => {
  it('nem por cabecalho, corpo, busca, mensagem, causa ou erro do banco', async () => {
    const sentry = createCapturingTransport()
    const { flush } = await buildApp(sentry.transport)
    const response = await app.inject({
      method: 'POST',
      url: `/customers/${CPF}/charges?busca=${encodeURIComponent(`${NAME} ${PHONE}`)}&email=${EMAIL}`,
      headers: {
        authorization: `Bearer ${NAME}`,
        cookie: `cliente=${EMAIL}`,
        'user-agent': `App de ${NAME}`,
        'x-forwarded-for': '203.0.113.7',
        [REQUEST_ID_HEADER]: CPF,
        'x-customer': `${NAME} ${PHONE} ${AMOUNT}`,
      },
      payload: PERSONAL,
    })
    await flush()

    expect(response.statusCode).toBe(500)
    const everythingSent = sentry.envelopes.join('\n')
    expect(sentry.envelopes).toHaveLength(1)
    expect(everythingSent).not.toMatch(ANY_PERSONAL)
    expect(everythingSent).not.toMatch(/203\.0\.113|127\.0\.0\.1|Bearer|cookie/i)
    /* E o que resolve o chamado continua la. */
    expect(everythingSent).toContain('sqlstate=23505 table=customers')
    expect(everythingSent).toContain('apps/api/src/plugins/error-reporting.test.ts')
  })
})

describe('erro esperado nao e incidente', () => {
  it.each([
    ['/invalid', 400],
    ['/forbidden', 403],
    ['/not-found', 404],
    ['/malformed-id', 404],
    ['/rota-que-nao-existe', 404],
  ])('%s responde %i e nada e enviado', async (url, status) => {
    const sentry = createCapturingTransport()
    const { flush } = await buildApp(sentry.transport)
    const response = await app.inject({ method: 'GET', url })
    await flush()

    expect(response.statusCode).toBe(status)
    expect(sentry.envelopes).toHaveLength(0)
  })

  it('corpo quebrado tambem nao', async () => {
    const sentry = createCapturingTransport()
    const { flush } = await buildApp(sentry.transport)
    const response = await app.inject({
      method: 'POST',
      url: `/customers/${randomUUID()}/charges`,
      headers: { 'content-type': 'application/json' },
      payload: '{quebrado',
    })
    await flush()

    expect(response.statusCode).toBe(400)
    expect(sentry.envelopes).toHaveLength(0)
  })
})

describe('Sentry fora do ar', () => {
  it.each([
    ['recusa a conexao', 'refuses'],
    ['nunca responde', 'hangs'],
  ] as const)('quando ele %s, a resposta e a mesma e o log continua', async (_name, failure) => {
    const { logLines } = await buildApp(createBrokenTransport(failure))
    const start = performance.now()
    const response = await app.inject({ method: 'GET', url: '/explode' })

    expect(performance.now() - start).toBeLessThan(1_000)
    expect(response.statusCode).toBe(500)
    expect(response.json()).toEqual({
      error: {
        code: 'INTERNAL',
        message: 'Algo deu errado do nosso lado. Tente de novo em instantes.',
        fields: [],
      },
      requestId: response.headers[REQUEST_ID_HEADER],
    })
    expect(logLines.join('')).toContain('erro nao tratado')
  })
})

describe('cobranca sem link de pagamento — NR-439', () => {
  const failed = { companyId: COMPANY_ID, requestId: 'req-1', externalReference: `${COMPANY_ID}:1` }

  async function failWith(cause: unknown) {
    const sentry = createCapturingTransport()
    const { reporter } = await createErrorReporter({
      service: 'api',
      dsn: FAKE_DSN,
      environment: 'staging',
      release: '0d7df384',
      transport: sentry.transport,
    })
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    paymentLinkFailureLog(reporter)(failed, cause)
    await reporter.flush(1_000)
    const lines = log.mock.calls.map((call) => String(call[0]))
    log.mockRestore()
    return { lines, events: sentry.events() }
  }

  it('o provedor fora vai ao log e ao time, com a loja e o pedido', async () => {
    const { lines, events } = await failWith(
      new ErroDeIntegracao('O Asaas não criou o link de pagamento.', {
        provedor: 'asaas',
        operacao: 'criar link de pagamento',
        status: 503,
      }),
    )
    expect(lines).toEqual([
      `Cobranca sem link de pagamento companyId=${COMPANY_ID} requestId=req-1: O Asaas não criou o link de pagamento.`,
    ])
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ tags: { tool: 'send_charge' } })
  })

  it('loja sem conta de recebimento fica no log, e nao vira alerta', async () => {
    const { lines, events } = await failWith(new ReceivingAccountMissingError())
    expect(lines).toHaveLength(1)
    expect(events).toEqual([])
  })

  it('sem destino configurado, o log continua', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    paymentLinkFailureLog(undefined)(failed, 'nem erro e')
    expect(log.mock.calls[0]?.[0]).toContain('causa desconhecida')
    log.mockRestore()
  })
})
