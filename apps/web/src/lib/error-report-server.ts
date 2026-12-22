import 'server-only'
import {
  buildAllowedEvent,
  parsePublishedStack,
  reviewEvent,
  type ErrorEvent,
} from '@na-regua/observability'
import { createErrorRelay, type ErrorRelay } from '@na-regua/observability/relay'
import { chamarApi } from './api-server'
import type { ErrorSettings } from './error-capture'
import { routeModelFromFile } from './route-model'
import { SESSION_COOKIE } from './session'

/**
 * A ponte do site e do app com o Sentry — spec 014, NR-403.
 *
 * O navegador e o aparelho falam com o nosso servidor, e so ele fala com o
 * Sentry. A chave, o ambiente e o portao da politica (FR-035) ficam aqui, e a
 * mesma imagem serve qualquer ambiente.
 */

let relay: ErrorRelay | undefined

function errorRelay(): ErrorRelay {
  /* Lido no primeiro uso, e nao na carga do modulo: o `next build` tambem o
     carrega, e la nao ha ambiente nenhum. Vazio conta como ausente. */
  relay ??= createErrorRelay({
    dsn: process.env.SENTRY_DSN || undefined,
    environment: process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV,
  })
  return relay
}

const currentRelease = (): string | undefined => process.env.DEPLOY_TAG || undefined

export const errorSettings = (): ErrorSettings => ({
  enabled: errorRelay().offReason === undefined,
  release: currentRelease() ?? null,
})

/** Diz no log por que nao envia, como a api e o worker fazem na subida. */
export function logErrorReportingState(): void {
  const { offReason } = errorRelay()
  if (offReason !== undefined) console.warn('[erros] envio ao Sentry desligado:', offReason)
}

/** Relatar o erro nao pode esperar uma api que talvez seja a causa dele. */
const SESSION_TIMEOUT_MS = 2_000

/** A empresa e o usuario vem da sessao, e nunca do que a pagina disser. */
async function idsOfSession(token: string | undefined) {
  if (token === undefined) return {}
  const session = await chamarApi<{ userId: string; activeCompanyId: string | null }>('/auth/me', {
    token,
    timeoutMs: SESSION_TIMEOUT_MS,
  }).catch(() => undefined)
  if (!session?.ok) return {}
  return { userId: session.dados.userId, companyId: session.dados.activeCompanyId ?? undefined }
}

function withIds(
  event: ErrorEvent,
  { companyId, userId }: { companyId?: string | undefined; userId?: string | undefined },
): ErrorEvent {
  return {
    ...event,
    tags: { ...event.tags, companyId },
    user: userId === undefined ? {} : { id: userId },
  }
}

/**
 * O evento que chegou pela rota publica. `false` = nao e nosso, e nao segue.
 *
 * O app nao tem cookie: ele guarda os proprios ids e os manda no evento. Sao
 * numeros internos, so aceitos como UUID, e servem apenas para achar o erro.
 */
export async function relayClientEvent(
  input: unknown,
  sessionToken: string | undefined,
): Promise<boolean> {
  const event = reviewEvent(input)
  const service = event?.tags?.service
  if (event === undefined || (service !== 'web' && service !== 'mobile')) return false

  const identified = service === 'web' ? withIds(event, await idsOfSession(sessionToken)) : event
  /* A segunda leitura garante o formato dos ids que vieram da api. */
  const allowed = reviewEvent(identified)
  if (allowed !== undefined) await errorRelay().send(allowed)
  return true
}

type ServerRequest = {
  readonly method: string
  readonly headers: Readonly<Record<string, string | string[] | undefined>>
}

function sessionTokenOf({ headers }: ServerRequest): string | undefined {
  const cookie = headers.cookie
  const text = Array.isArray(cookie) ? cookie.join('; ') : (cookie ?? '')
  const prefix = `${SESSION_COOKIE}=`
  const pair = text.split('; ').find((part) => part.startsWith(prefix))
  return pair === undefined ? undefined : decodeURIComponent(pair.slice(prefix.length))
}

const digestOf = (error: unknown): string | undefined => {
  const digest = (error as { digest?: unknown } | null | undefined)?.digest
  return typeof digest === 'string' ? digest : undefined
}

/** Erro que o proprio Next pegou ao montar uma pagina ou responder uma rota. */
export async function reportServerError(
  error: unknown,
  request: ServerRequest,
  { routePath }: { readonly routePath: string },
): Promise<void> {
  if (errorRelay().offReason !== undefined) return
  try {
    const { companyId, userId } = await idsOfSession(sessionTokenOf(request))
    const requestId = (error as { requestId?: string } | null | undefined)?.requestId
    const release = currentRelease()
    await errorRelay().send(
      buildAllowedEvent(
        {
          type: undefined,
          event_id: crypto.randomUUID().replaceAll('-', ''),
          timestamp: Date.now() / 1_000,
          platform: 'node',
          ...(release === undefined ? {} : { release }),
          tags: {
            service: 'web',
            route: routeModelFromFile(routePath),
            method: request.method,
            digest: digestOf(error),
            requestId,
            companyId,
          },
          ...(userId === undefined ? {} : { user: { id: userId } }),
        },
        error,
        parsePublishedStack,
      ),
    )
  } catch {
    /* O Next ja escreveu o erro no log. Relatar nao pode virar o segundo. */
  }
}
