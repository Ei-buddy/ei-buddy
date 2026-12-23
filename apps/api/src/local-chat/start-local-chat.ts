import { createServer, type AddressInfo } from 'node:net'
import { createPhrasebookModel } from '@na-regua/agent/test-support'
import { motivoDoErro } from '@na-regua/contracts'
import { startFakeMeta, type FakeMeta } from '@na-regua/whatsapp/fake-meta'
import { startChatServer, type ChatServer } from '@na-regua/whatsapp/fake-meta/chat'
import Fastify from 'fastify'
import { registerErrorHandler } from '../plugins/error-handler.js'
import { buildLoggerOptions, generateRequestId } from '../plugins/logging.js'
import { registerSession } from '../plugins/session.js'
import { registerAuthRoutes } from '../routes/auth.js'
import { registerCadastroRoutes } from '../routes/cadastro.js'
import { registerWhatsAppWebhookRoutes } from '../routes/whatsapp-webhook.js'
import { describeModel, trackSpending } from './model.js'
import {
  checkEnvironment,
  environmentFor,
  LocalChatError,
  newCredentials,
  resolveModel,
  type LocalChatOptions,
  type ModelChoice,
} from './settings.js'
import { createTestShops } from './test-shops.js'

/**
 * O chat local — NR-420, spec 015 FR-005 e FR-006.
 *
 * Sobe, em um processo só, o Fake no lugar da Meta, a rota do webhook com a
 * composição de verdade, e a tela. Não usa a api do `pnpm dev`: ela teria de
 * reiniciar com outro `.env`, e a troca do modelo pelo dublê não pode existir em
 * um processo que também atende gente.
 */

type Composition = typeof import('../composition.js')

export type LocalChat = {
  readonly url: string
  readonly model: ModelChoice
  stop(): Promise<void>
}

export type StartLocalChatOptions = Omit<LocalChatOptions, 'port'> & {
  /** Ausente: porta livre qualquer. */
  readonly port?: number
  /** Onde lembrar as lojas de teste criadas. */
  readonly shopsFile: string
}

export async function startLocalChat(options: StartLocalChatOptions): Promise<LocalChat> {
  checkEnvironment(process.env)
  if (options.port !== undefined) await checkPort(options.port)
  const model = resolveModel(options.model, process.env)
  const credentials = newCredentials()
  const fake = await startFakeMeta(credentials)
  const cleanups: (() => Promise<unknown>)[] = [() => fake.stop()]
  const stop = async () => {
    for (const cleanup of cleanups.toReversed()) await cleanup()
  }

  try {
    Object.assign(process.env, environmentFor(model, fake.url, credentials))
    const composition = await loadComposition()
    cleanups.push(() => composition.shutdown())
    await checkServices(composition)

    const chat = await connect({
      ...options,
      requested: options.model,
      composition,
      fake,
      model,
      cleanups,
      credentials,
    })
    return { url: chat.url, model, stop }
  } catch (error) {
    await stop()
    throw error
  }
}

/** Antes de subir o resto, para a resposta sair na hora. */
async function checkPort(port: number): Promise<void> {
  const probe = createServer()
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject)
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve()))
  }).catch(() => {
    throw new LocalChatError(
      `Não consegui abrir a porta ${port}: ela já está em uso. Escolha outra: pnpm chat:local --porta=${port + 1}`,
    )
  })
}

/** Import tardio: a composição lê o ambiente ao ser carregada. */
async function loadComposition(): Promise<Composition> {
  try {
    return await import('../composition.js')
  } catch (error) {
    throw new LocalChatError(motivoDoErro(error))
  }
}

async function checkServices(composition: Composition): Promise<void> {
  const [database, redis] = await Promise.all([
    composition.checkDatabase(),
    composition.checkRedis(),
  ])
  const down = [...(database.ok ? [] : ['o Postgres']), ...(redis.ok ? [] : ['o Redis'])]
  if (down.length > 0) {
    throw new LocalChatError(
      `Não consegui usar ${down.join(' nem ')}. Abra o Docker Desktop e rode: pnpm infra:up`,
    )
  }

  const isolation = await composition.checkIsolation()
  if (isolation.status === 'bypassed') throw new LocalChatError(isolation.reason)
}

async function connect({
  composition,
  fake,
  model,
  cleanups,
  credentials,
  ...options
}: StartLocalChatOptions & {
  readonly requested: ModelChoice
  readonly composition: Composition
  readonly fake: FakeMeta
  readonly model: ModelChoice
  readonly cleanups: (() => Promise<unknown>)[]
  readonly credentials: ReturnType<typeof newCredentials>
}): Promise<ChatServer> {
  const spending = trackSpending(() => chat.refresh())

  const agent = await composition.buildAgentDeps(
    model === 'double' ? { model: createPhrasebookModel() } : {},
  )
  if (agent === null) throw new LocalChatError('O Buddy não montou. Confira o .env.')
  const { aiTurns, aiBudget, ...runtime } = agent.runtime
  const webhook = composition.buildWhatsAppWebhookDeps({
    ...agent,
    runtime: {
      ...runtime,
      /* O dublê não custa: gravar o turno dele só sujaria a medida de custo. */
      ...(model === 'double' || aiTurns === undefined
        ? {}
        : { aiTurns: spending.watch(aiTurns), ...(aiBudget === undefined ? {} : { aiBudget }) }),
    },
  })
  const peers = webhook.meta?.peers
  if (peers === undefined) throw new LocalChatError('O canal do WhatsApp não montou.')

  const api = Fastify({ logger: buildLoggerOptions('warn'), genReqId: generateRequestId })
  registerErrorHandler(api)
  registerWhatsAppWebhookRoutes(api, webhook)
  cleanups.push(() => api.close())
  await api.listen({ port: 0, host: '127.0.0.1' })
  const { port } = api.server.address() as AddressInfo
  await fake.connectWebhook(`http://127.0.0.1:${port}/webhooks/whatsapp`, credentials.verifyToken)

  const shops = createTestShops({
    api: buildSignupApi(composition),
    peers,
    file: options.shopsFile,
  })
  await checkSchema(() => shops.find('550000000000'))

  const chat = await startChatServer({
    fake,
    shops,
    model: describeModel({
      requested: options.requested,
      used: model,
      modelName: composition.env.AGENT_MODEL,
      spending,
    }),
    ...(options.port === undefined ? {} : { port: options.port }),
  })
  cleanups.push(chat.stop)
  return chat
}

/** O cadastro de verdade, sem porta: só o chat o chama, em memória. */
function buildSignupApi(composition: Composition) {
  const api = Fastify({ logger: buildLoggerOptions('error'), genReqId: generateRequestId })
  registerErrorHandler(api)
  const auth = composition.buildAuthDeps()
  registerSession(api, auth.sessions)
  registerAuthRoutes(api, auth)
  registerCadastroRoutes(api, composition.buildCadastroDeps())
  return api
}

/** Função ou tabela que não existe: o banco está vazio ou atrasado. */
const MISSING_SCHEMA_CODES = ['42883', '42P01', '3F000']

async function checkSchema(probe: () => Promise<unknown>): Promise<void> {
  try {
    await probe()
  } catch (error) {
    const { code } = error as { readonly code?: string }
    if (!MISSING_SCHEMA_CODES.includes(code ?? '')) throw error
    throw new LocalChatError('O banco local está sem as tabelas. Rode: pnpm db:migrate')
  }
}
