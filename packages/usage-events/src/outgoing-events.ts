import type { PostHog } from 'posthog-node'

/**
 * De quais lojas ainda ha evento na fila do SDK — NR-416.
 *
 * Um evento que chegasse ao PostHog depois de a loja ser apagada ficaria la. E o
 * SDK nao diz que a fila nao esvaziou: sem rede, `flush()` termina bem, sem erro, e
 * ele tenta de novo sozinho. Por isso cada evento e acompanhado daqui, da entrada
 * na fila (`capture`) ate sair dela (`flush`), entregue ou recusado.
 */

/** Quem espera e uma pessoa na tela; a fila continua tentando sem ela. */
const DRAIN_TIMEOUT_MS = 8_000

type QueuedEvent = {
  readonly uuid: string
  readonly distinct_id: string
  readonly options?: { readonly process_person_profile?: boolean }
}

export type OutgoingEvents = {
  /** Esvazia a fila e diz quando saiu o ultimo evento da loja. Lanca se algum ficou. */
  lastDeliveryOf(companyId: string): Promise<Date | undefined>
}

export function trackOutgoingEvents(
  client: Pick<PostHog, 'on' | 'flush'>,
  maxQueuedEvents: number,
): OutgoingEvents {
  const waiting = new Map<string, string>()
  const lastDelivery = new Map<string, Date>()

  client.on('capture', ({ uuid, distinct_id }: QueuedEvent) => {
    waiting.set(uuid, distinct_id)
    /* Fila cheia: o SDK joga fora o mais velho, e nao avisa por aqui. */
    const [oldest] = waiting.keys()
    if (waiting.size > maxQueuedEvents && oldest !== undefined) waiting.delete(oldest)
  })
  client.on('flush', (sent: readonly QueuedEvent[]) => {
    for (const { uuid, distinct_id, options } of sent) {
      waiting.delete(uuid)
      /* So loja: o cadastro iniciado tem identificador novo a cada vez. */
      if (options?.process_person_profile === true) lastDelivery.set(distinct_id, new Date())
    }
  })

  return {
    lastDeliveryOf: async (companyId) => {
      await atMost(client.flush(), DRAIN_TIMEOUT_MS)
      if ([...waiting.values()].includes(companyId)) {
        throw new Error('ainda ha evento desta loja na fila')
      }
      return lastDelivery.get(companyId)
    },
  }
}

async function atMost(work: Promise<void>, timeoutMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs)
  })
  await Promise.race([work, deadline])
  clearTimeout(timer)
}
