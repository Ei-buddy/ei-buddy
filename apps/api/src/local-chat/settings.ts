import { randomUUID } from 'node:crypto'
import { parseArgs } from 'node:util'

/** O que a pessoa pediu na linha de comando, e o que o chat troca no ambiente — NR-420. */

/** Problema que a pessoa resolve sozinha: a tela mostra só a mensagem, sem a pilha. */
export class LocalChatError extends Error {
  override readonly name = 'LocalChatError'
}

export type ModelChoice = 'double' | 'real'

export type LocalChatOptions = {
  readonly model: ModelChoice
  readonly port: number
}

export const DEFAULT_PORT = 4020

const MODEL_NAMES: Readonly<Record<string, ModelChoice>> = {
  duble: 'double',
  dublê: 'double',
  real: 'real',
}

export function readOptions(argv: readonly string[]): LocalChatOptions {
  const { modelo = 'duble', porta = String(DEFAULT_PORT) } = parseFlags(argv)
  const model = MODEL_NAMES[modelo]
  if (model === undefined) throw new LocalChatError('Use --modelo=duble ou --modelo=real.')

  const port = Number(porta)
  if (!Number.isInteger(port) || port < 1024 || port > 65_535) {
    throw new LocalChatError('A porta precisa ser um número entre 1024 e 65535.')
  }
  return { model, port }
}

function parseFlags(argv: readonly string[]) {
  try {
    /* O `--` solto é o que o pnpm antigo repassa. */
    const args = argv.filter((arg) => arg !== '--')
    return parseArgs({ args, options: { modelo: { type: 'string' }, porta: { type: 'string' } } })
      .values
  } catch {
    throw new LocalChatError(
      'Não entendi os parâmetros. Use: pnpm chat:local --modelo=duble|real --porta=4020',
    )
  }
}

const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]']

/**
 * Recusa o que não é a máquina de quem desenvolve, e diz tudo o que falta de uma
 * vez. O chat grava no banco: um `.env` apontado para um servidor não pode passar.
 */
export function checkEnvironment(source: NodeJS.ProcessEnv): void {
  if (source['NODE_ENV'] === 'production' || isFilled(source['DEPLOY_TAG'])) {
    throw new LocalChatError(
      'O chat local não roda em produção nem em servidor. Use-o na sua máquina.',
    )
  }
  if (!isFilled(source['DATABASE_URL'])) {
    throw new LocalChatError('Falta o arquivo .env com DATABASE_URL. Rode: pnpm setup')
  }

  const problems = ['DATABASE_URL', 'REDIS_URL']
    .filter((name) => !isLoopback(source[name]))
    .map((name) => `- ${name} precisa apontar para localhost ou 127.0.0.1.`)
  if (problems.length > 0) {
    throw new LocalChatError(`O chat local só usa serviços desta máquina:\n${problems.join('\n')}`)
  }
}

function isFilled(value: string | undefined): value is string {
  return value !== undefined && value.trim() !== ''
}

function isLoopback(value: string | undefined): boolean {
  if (!isFilled(value) || !URL.canParse(value)) return false
  const { hostname, searchParams } = new URL(value)
  /* O driver do Postgres aceita `?host=`, e ele vence o endereço. */
  return LOOPBACK_HOSTS.includes(hostname) && !searchParams.has('host')
}

export type ChannelCredentials = {
  readonly phoneNumberId: string
  readonly apiToken: string
  readonly appSecret: string
  readonly verifyToken: string
}

/** Só valem entre a api e o Fake desta execução. */
export function newCredentials(): ChannelCredentials {
  return {
    phoneNumberId: '100000000000420',
    apiToken: randomUUID(),
    appSecret: randomUUID(),
    verifyToken: randomUUID(),
  }
}

/** Sem chave não há modelo real: cai no dublê, e a tela diz por quê. */
export function resolveModel(requested: ModelChoice, source: NodeJS.ProcessEnv): ModelChoice {
  return requested === 'real' && isFilled(source['OPENAI_API_KEY']) ? 'real' : 'double'
}

/**
 * O que muda no ambiente deste processo antes de a composição ser lida.
 *
 * Fora o Fake e, se pedido, o modelo, nenhum provedor de verdade fica ligado: a
 * conversa de teste não cobra, não emite nota, não manda e-mail nem alerta.
 */
export function environmentFor(
  model: ModelChoice,
  fakeUrl: string,
  credentials: ChannelCredentials,
): Readonly<Record<string, string>> {
  return {
    WHATSAPP_PROVIDER: 'meta',
    WHATSAPP_API_BASE_URL: fakeUrl,
    WHATSAPP_PHONE_NUMBER_ID: credentials.phoneNumberId,
    WHATSAPP_API_TOKEN: credentials.apiToken,
    WHATSAPP_WEBHOOK_SECRET: credentials.appSecret,
    WHATSAPP_VERIFY_TOKEN: credentials.verifyToken,
    PAYMENTS_PROVIDER: 'fake',
    BILLING_PROVIDER: 'fake',
    ASAAS_API_KEY: '',
    FISCAL_PROVIDER: 'fake',
    FOCUS_REVENDA_TOKEN: '',
    /* Sem ela, a credencial de cobrança que uma loja tenha gravado não se abre. */
    SECRETS_KEY: '',
    EMAIL_PROVIDER: 'log',
    SENTRY_DSN: '',
    DISCORD_ALERTS_WEBHOOK_URL: '',
    USAGE_EVENTS_ENABLED: 'false',
    POSTHOG_PROJECT_KEY: '',
    POSTHOG_DELETION_KEY: '',
    PROVIDER_FAULTS: '',
    ...(model === 'double' ? { OPENAI_API_KEY: '' } : {}),
  }
}
