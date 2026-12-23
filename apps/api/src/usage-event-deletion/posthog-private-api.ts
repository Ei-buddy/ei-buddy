import { UsageEventStoreError, type UsageEventStore } from '@na-regua/core'
import { z } from 'zod'

/**
 * A api privada do PostHog, so para apagar os eventos de UMA loja — FR-037, NR-416.
 *
 * O `distinct_id` de cada evento e o uuid da loja (`usage-events/posthog-sink.ts`),
 * entao apagar a loja e apagar um perfil com os eventos dele. O perfil sai em
 * minutos; os eventos, no lote do fim de semana, e so entram nele os pedidos feitos
 * ate dois dias antes.
 *
 * A chave daqui le e apaga o projeto INTEIRO. Por isso o caminho e sempre um dos
 * tres abaixo, sempre com um uuid conferido, e nada do que o PostHog responde vai
 * para o log ou para o erro.
 */

export type PostHogDeletionDestination = {
  readonly key: string | undefined
  readonly projectId: string | undefined
  /** O mesmo `POSTHOG_HOST` do envio. Ausente = a Uniao Europeia. */
  readonly host: string | undefined
  readonly environment: string
}

export type PostHogDeletionConfig = PostHogDeletionDestination & {
  /** A fila de envio desta api. */
  readonly outgoing: Pick<UsageEventStore, 'lastDeliveryOf'>
  readonly log: (message: string, fields: Record<string, unknown>) => void
  /** So para teste. */
  readonly timeoutMs?: number
}

/** A api privada nao atende no endereco de envio, `eu.i.posthog.com`. */
const PRIVATE_EU_HOST = 'https://eu.posthog.com'
const SENDING_EU_HOST = 'https://eu.i.posthog.com'
const REQUEST_TIMEOUT_MS = 10_000

/** A mesma forma na chave pessoal e na de conta de servico. A de envio e `phc_`. */
const DELETION_KEY = /^phx_[\w-]{20,}$/
/** Numero, e nunca `@current`, que seria o projeto que estiver aberto na conta. */
const PROJECT_ID = /^\d{1,12}$/
const LOCAL_HOST = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/

/** Por que a exclusao esta desligada, ou `undefined` se pode ser pedida. */
export function posthogDeletionOffReason({
  key,
  projectId,
  host,
  environment,
}: PostHogDeletionDestination): string | undefined {
  if (key === undefined) return 'POSTHOG_DELETION_KEY ausente'
  if (!DELETION_KEY.test(key)) return 'POSTHOG_DELETION_KEY fora do formato phx_...'
  if (projectId === undefined || !PROJECT_ID.test(projectId)) {
    return 'POSTHOG_PROJECT_ID ausente ou fora do formato: e o numero do projeto'
  }
  const isLocalAllowed = environment !== 'production' && LOCAL_HOST.test(host ?? '')
  if (host !== undefined && host !== SENDING_EU_HOST && !isLocalAllowed) {
    return 'POSTHOG_HOST fora da regiao da Uniao Europeia'
  }
  return undefined
}

const uuidSchema = z.uuid()

const profilesSchema = z.object({
  results: z.array(z.object({ uuid: uuidSchema, distinct_ids: z.array(z.string()) })),
})

/** So o aceite: perfil achado, eventos na fila de la e nenhum erro. */
const acceptedSchema = z.object({
  persons_found: z.literal(1),
  events_queued_for_deletion: z.literal(true),
  deletion_errors: z.array(z.unknown()).max(0).optional(),
})

const deletionsSchema = z.object({
  results: z.array(z.object({ person_uuid: uuidSchema, status: z.enum(['pending', 'completed']) })),
})

function reasonOf(status: number): UsageEventStoreError['reason'] {
  if (status === 401 || status === 403) return 'unauthorized'
  if (status === 404) return 'project_not_found'
  return status === 429 || status >= 500 ? 'unavailable' : 'unexpected_answer'
}

export function createPostHogEventStore(config: PostHogDeletionConfig): UsageEventStore {
  const { key, projectId, host, log, outgoing, timeoutMs = REQUEST_TIMEOUT_MS } = config
  const isConfigured = posthogDeletionOffReason(config) === undefined
  const origin = LOCAL_HOST.test(host ?? '') ? host : PRIVATE_EU_HOST

  function fail(reason: UsageEventStoreError['reason'], status?: number): never {
    log('exclusao de eventos de uso no PostHog falhou', { reason, ...(status && { status }) })
    throw new UsageEventStoreError(reason)
  }

  async function ask<T>(schema: z.ZodType<T>, path: string, init: RequestInit = {}): Promise<T> {
    if (!isConfigured) throw new Error('a exclusao no PostHog nao esta configurada')

    const response = await fetch(`${origin}/api/projects/${projectId}/persons/${path}`, {
      ...init,
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      /* A chave nao acompanha ninguem para outro endereco. */
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    }).catch(() => fail('unavailable'))
    if (!response.ok) return fail(reasonOf(response.status), response.status)

    const parsed = schema.safeParse(await response.json().catch(() => undefined))
    return parsed.success ? parsed.data : fail('unexpected_answer', response.status)
  }

  return {
    isConfigured,

    lastDeliveryOf: async (companyId) => {
      try {
        return await outgoing.lastDeliveryOf(companyId)
      } catch {
        return fail('events_in_transit')
      }
    },

    findProfile: async (companyId) => {
      const query = new URLSearchParams({ distinct_id: uuidSchema.parse(companyId) })
      const { results } = await ask(profilesSchema, `?${query}`)
      const [profile] = results
      if (profile === undefined) return undefined
      /* Sem o filtro, o PostHog devolveria todas as lojas. */
      if (results.length > 1 || !profile.distinct_ids.includes(companyId)) {
        return fail('unexpected_answer')
      }
      return { id: profile.uuid, isOnlyThisCompany: profile.distinct_ids.length === 1 }
    },

    deleteEvents: async (companyId) => {
      const body = JSON.stringify({
        distinct_ids: [uuidSchema.parse(companyId)],
        delete_events: true,
      })
      await ask(acceptedSchema, 'bulk_delete/', { method: 'POST', body })
    },

    deletionStatus: async (profileId) => {
      const query = new URLSearchParams({ person_uuid: uuidSchema.parse(profileId) })
      const { results } = await ask(deletionsSchema, `deletion_status/?${query}`)
      const statuses = results.filter((r) => r.person_uuid === profileId).map((r) => r.status)
      if (statuses.length === 0) return 'unknown'
      return statuses.includes('pending') ? 'pending' : 'completed'
    },
  }
}
