import { randomUUID } from 'node:crypto'
import { usageEventRecordSchema, type UsageEventRecord } from '@na-regua/contracts'
import type { EventMessage } from 'posthog-node'
import { trackOutgoingEvents, type OutgoingEvents } from './outgoing-events.js'
import { POSTHOG_EU_HOST, posthogOffReason, type PostHogDestination } from './posthog-gate.js'

/**
 * Os eventos de uso a caminho do PostHog — spec 014, NR-412, ADR-0018.
 *
 * ## Quem e quem la dentro
 *
 * O `distinct_id`, que o PostHog chama de pessoa, e a LOJA: o uuid dela no nosso
 * banco. A pessoa vai em `user_id`, tambem so o uuid. Os dois sao sorteados e nao
 * dizem nada a quem nao tem o nosso banco.
 *
 * E a loja, e nao a pessoa, por dois motivos: a pergunta da spec e onde cada LOJA
 * parou, e uma venda comeca com uma atendente e termina com outra; e apagar uma
 * loja (NR-416) fica sendo apagar UM `distinct_id`. Por pessoa, quem trabalha em
 * duas lojas levaria junto os eventos da outra.
 *
 * O PostHog so apaga por `distinct_id` o que tem perfil: por isso
 * `process_person_profile` e verdadeiro aqui, com o perfil sempre vazio. O
 * cadastro iniciado nao tem a quem pertencer: identificador novo a cada um, sem perfil.
 */

/**
 * A forma da porta `UsageEventSink`, de `core`. Repetida porque adapter nao importa
 * `core`: quem confere que as duas batem e o compilador, em cada `composition.ts`.
 */
type Sink = {
  readonly isOn: boolean
  /** Nunca lanca e nunca espera a rede. */
  readonly send: (event: UsageEventRecord) => void
}

export type UsageEvents = {
  readonly sink: Sink
  /** Por que nao esta enviando; ausente quando esta. */
  readonly offReason?: string
  /** Entrega o que esta na fila, ate o teto. Nunca lanca. So para encerrar. */
  close(timeoutMs: number): Promise<void>
  /** Para apagar uma loja sem deixar evento a caminho — NR-416. */
  readonly outgoing: OutgoingEvents
}

export type UsageEventsConfig = PostHogDestination & {
  readonly log: (message: string, fields: Record<string, unknown>) => void
  /** So para teste: os operadores que a politica declara. */
  readonly declaredProcessors?: readonly string[]
}

const FLUSH_INTERVAL_MS = 5_000
const REQUEST_TIMEOUT_MS = 5_000
const MAX_RETRIES = 2
/** Com o PostHog fora, os mais velhos saem: melhor perder evento que memoria. */
const MAX_QUEUED_EVENTS = 2_000
/** Uma queda longa vira um aviso a cada dez minutos, e nao um a cada envio. */
const FAILURE_LOG_INTERVAL_MS = 10 * 60 * 1_000

const PROPERTIES = ['platform', 'screen', 'app_version', 'user_id'] as const

const propertiesOf = (event: UsageEventRecord): Record<string, string> => ({
  platform: event.platform,
  ...(event.screen === undefined ? {} : { screen: event.screen }),
  ...(event.appVersion === undefined ? {} : { app_version: event.appVersion }),
  ...(event.userId === null ? {} : { user_id: event.userId }),
})

/**
 * O ultimo filtro, depois de tudo que o SDK acrescenta. Remontado do zero, como no
 * Sentry: o que uma versao nova dele passar a coletar nao esta aqui, entao nao sai.
 */
function onlyAllowed({
  distinctId,
  event,
  timestamp,
  uuid,
  options,
  properties = {},
}: EventMessage): EventMessage {
  return {
    ...(distinctId === undefined ? {} : { distinctId }),
    ...(timestamp === undefined ? {} : { timestamp }),
    ...(uuid === undefined ? {} : { uuid }),
    event,
    options: { process_person_profile: options?.process_person_profile === true },
    properties: {
      ...Object.fromEntries(
        PROPERTIES.flatMap((key) =>
          properties[key] === undefined ? [] : [[key, properties[key]]],
        ),
      ),
      /* Sem isto o PostHog procura a cidade pelo endereco de quem enviou. */
      $geoip_disable: true,
    },
  }
}

/** So o codigo HTTP: o resto da mensagem pode trazer texto do servidor de la. */
const failureReason = (error: unknown): string =>
  /HTTP \d{3}/.exec(error instanceof Error ? error.message : '')?.[0] ?? 'sem resposta'

function createFailureLog(log: UsageEventsConfig['log']): (error: unknown) => void {
  let failures = 0
  let loggedAt = Number.NEGATIVE_INFINITY
  return (error) => {
    failures += 1
    const now = performance.now()
    if (now - loggedAt < FAILURE_LOG_INTERVAL_MS) return
    log('eventos de uso nao chegaram ao PostHog', { motivo: failureReason(error), failures })
    loggedAt = now
    failures = 0
  }
}

/** Nunca lanca: sem PostHog, o processo sobe do mesmo jeito (FR-007). */
export async function createUsageEvents(config: UsageEventsConfig): Promise<UsageEvents> {
  const offReason = posthogOffReason(config, config.declaredProcessors)
  if (offReason !== undefined) return off(offReason)

  try {
    return await createPostHogEvents(config, config.projectKey!)
  } catch {
    return off('o SDK do PostHog nao carregou')
  }
}

const off = (offReason: string): UsageEvents => ({
  sink: { isOn: false, send: () => {} },
  offReason,
  close: async () => {},
  outgoing: { lastDeliveryOf: async () => undefined },
})

async function createPostHogEvents(
  { host, log }: UsageEventsConfig,
  projectKey: string,
): Promise<UsageEvents> {
  /* So com chave: sem ela, ninguem paga a carga do SDK na subida. */
  const { PostHog } = await import('posthog-node')
  const client = new PostHog(projectKey, {
    host: host ?? POSTHOG_EU_HOST,
    disableGeoip: true,
    flushInterval: FLUSH_INTERVAL_MS,
    requestTimeout: REQUEST_TIMEOUT_MS,
    captureMaxRetries: MAX_RETRIES,
    maxQueueSize: MAX_QUEUED_EVENTS,
    beforeSend: onlyAllowed,
  })
  /* Sem ouvinte, o SDK escreve a falha direto no console, fora do nosso log. */
  client.on('error', createFailureLog(log))

  return {
    outgoing: trackOutgoingEvents(client, MAX_QUEUED_EVENTS),
    sink: {
      isOn: true,
      send: (input) => {
        /* Conferido na saida tambem: o evento do servidor nao passou pela rota. */
        const parsed = usageEventRecordSchema.safeParse(input)
        if (!parsed.success) {
          log('evento de uso fora da lista: nao saiu', {})
          return
        }
        const event = parsed.data
        try {
          client.capture({
            distinctId: event.companyId ?? randomUUID(),
            event: event.name,
            timestamp: event.occurredAt,
            options: { process_person_profile: event.companyId !== null },
            properties: propertiesOf(event),
          })
        } catch {
          /* Medir nao vale uma requisicao com erro. */
        }
      },
    },
    close: async (timeoutMs) => {
      try {
        await client.shutdown(timeoutMs)
      } catch {
        /* Encerrar nao pode depender do PostHog. */
      }
    },
  }
}
