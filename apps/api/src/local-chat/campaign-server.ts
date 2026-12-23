import { createServer, request as forwardRequest } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createPhrasebookModel } from '@na-regua/agent/test-support'
import { motivoDoErro } from '@na-regua/contracts'
import Fastify from 'fastify'
import { registerErrorHandler } from '../plugins/error-handler.js'
import { buildLoggerOptions, generateRequestId } from '../plugins/logging.js'
import { registerRateLimit } from '../plugins/rate-limit.js'
import { registerSession } from '../plugins/session.js'
import { registerAgentRoutes } from '../routes/agent.js'
import { registerWhatsAppWebhookRoutes } from '../routes/whatsapp-webhook.js'
import { createModelSwitch, isModelState } from './model-switch.js'
import { checkEnvironment, LocalChatError } from './settings.js'

/**
 * O Buddy da campanha de QA — NR-427, spec 015 FR-008.
 *
 * O `qa/servers.ts` o sobe ao lado da api. Ele atende o assistente e o webhook do
 * WhatsApp com as rotas e a composição de verdade e o modelo dublê, e repassa todo
 * o resto à api. O site aponta para ele, e assim a pergunta passa por tela, BFF,
 * rota, agente, `core` e Postgres. A troca do modelo mora aqui porque não pode
 * existir em um processo que também atende gente.
 *
 * O dublê cai, atrasa e volta por `POST /campanha/modelo`, sem reiniciar nada.
 */

const OWN_PATHS = ['/agent/', '/webhooks/whatsapp', '/campanha/']

const isOwnPath = (url = '/') => OWN_PATHS.some((path) => url.startsWith(path))

/** O pedido vai e volta como veio, e api fora do ar continua sendo conexão perdida. */
function forwardTo(target: URL, incoming: IncomingMessage, outgoing: ServerResponse): void {
  const forwarded = forwardRequest(
    target,
    { method: incoming.method, path: incoming.url, headers: incoming.headers },
    (answer) => {
      outgoing.writeHead(answer.statusCode ?? 502, answer.headers)
      answer.pipe(outgoing)
    },
  )
  forwarded.on('error', () => outgoing.destroy())
  outgoing.on('close', () => forwarded.destroy())
  incoming.pipe(forwarded)
}

function readPort(): number {
  const port = Number(process.env['BUDDY_PORT'])
  if (!Number.isInteger(port) || port < 1024) throw new LocalChatError('Falta BUDDY_PORT.')
  return port
}

async function start(): Promise<void> {
  checkEnvironment(process.env)
  if ((process.env['OPENAI_API_KEY'] ?? '') !== '') {
    throw new LocalChatError('A campanha não aceita OPENAI_API_KEY: o modelo é sempre o dublê.')
  }
  const port = readPort()
  /* Import tardio: a composição lê o ambiente ao ser carregada. */
  const composition = await import('../composition.js')
  const isolation = await composition.checkIsolation()
  if (isolation.status === 'bypassed') throw new LocalChatError(isolation.reason)

  const target = new URL(composition.env.API_URL)
  const app = Fastify({
    logger: buildLoggerOptions('warn'),
    genReqId: generateRequestId,
    serverFactory: (handle) =>
      createServer((incoming, outgoing) =>
        isOwnPath(incoming.url)
          ? handle(incoming, outgoing)
          : forwardTo(target, incoming, outgoing),
      ),
  })
  registerErrorHandler(app)
  await registerRateLimit(app, composition.getRedis())
  registerSession(
    app,
    composition.buildAuthDeps().sessions,
    composition.buildSituacaoDaAssinatura(),
  )

  const model = createModelSwitch()
  const agent = await composition.buildAgentDeps({
    model: createPhrasebookModel({ beforeAnswer: model.beforeAnswer }),
  })
  registerAgentRoutes(app, agent)
  registerWhatsAppWebhookRoutes(app, composition.buildWhatsAppWebhookDeps(agent))

  app.get('/campanha/modelo', async () => model.read())
  app.post('/campanha/modelo', async (request, reply) => {
    const { state } = (request.body ?? {}) as { state?: unknown }
    if (!isModelState(state)) return reply.code(400).send({ error: 'estado desconhecido' })
    model.set(state)
    return model.read()
  })

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      model.set('up')
      void app
        .close()
        .then(() => composition.shutdown())
        .finally(() => process.exit(0))
    })
  }
  await app.listen({ port, host: '127.0.0.1' })
}

start().catch((error: unknown) => {
  console.error(`O Buddy da campanha não subiu: ${motivoDoErro(error)}`)
  process.exit(1)
})
