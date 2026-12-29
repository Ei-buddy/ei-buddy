import diagnosticsChannel from 'node:diagnostics_channel'

/**
 * O tempo de TODAS as respostas, para o p95 da semana — FR-006, FR-012, NR-407.
 *
 * Nao depende do Sentry: o traco e sorteado, e com ele fora do ar ou sem conta o
 * numero continua existindo. Aqui so ha contagem por faixa de tempo, com o nome
 * da rota modelo ou do provedor. Nenhuma loja, pessoa ou valor.
 *
 * Soma em memoria e grava no Redis de tempos em tempos, fora da requisicao. Uma
 * chave por hora, que api e worker incrementam juntos e que sobrevive a reinicio.
 */

export type ResponseTimeKind = 'route' | 'provider' | 'job' | 'buddy'

type Commands = {
  hincrby(key: string, field: string, increment: number): Commands
  expire(key: string, seconds: number): Commands
  hgetall(key: string): Commands
  exec(): Promise<[error: Error | null, result: unknown][] | null>
}

/** O pedaco do ioredis que se usa aqui. */
export type ResponseTimeStore = { multi(): Commands; pipeline(): Commands }

/**
 * O teto de cada faixa, em ms. As metas dos requisitos (400, 800, 1.500, 3.000,
 * 5.000 e 8.000) estao aqui, e por isso "dentro ou fora da meta" e exato.
 */
export const BUCKETS_MS = [
  5, 10, 25, 50, 75, 100, 150, 200, 300, 400, 500, 600, 800, 1_000, 1_250, 1_500, 2_000, 2_500,
  3_000, 4_000, 5_000, 6_500, 8_000, 10_000, 15_000, 20_000, 30_000, 60_000,
] as const

export const ABOVE_ALL = 'inf'
export const HOUR_MS = 60 * 60_000
/** Cobre a semana do resumo e os 30 dias da SC-008. */
const KEPT_SECONDS = 35 * 24 * 60 * 60
const FLUSH_EVERY_MS = 15_000
/** Com o Redis fora por mais que isto, a hora mais antiga se perde. */
const MAX_PENDING_HOURS = 48

/** Hora cheia em UTC. O Brasil e UTC-3, entao a semana de la tambem cai em hora cheia. */
export const hourKey = (at: number): string =>
  `response-times:${new Date(at).toISOString().slice(0, 13)}`

type Measurement = {
  readonly kind: ResponseTimeKind
  readonly name: string
  readonly durationMs: number
}

/* Quem mede (um adapter embrulhado, uma rota) nao precisa receber o gravador. */
const measurements = diagnosticsChannel.channel('eibuddy:response-time')

export function recordResponseTime(kind: ResponseTimeKind, name: string, durationMs: number): void {
  measurements.publish({ kind, name, durationMs } satisfies Measurement)
}

function bucketOf(durationMs: number): string {
  return String(BUCKETS_MS.find((limit) => durationMs <= limit) ?? ABOVE_ALL)
}

export type ResponseTimeRecorder = {
  /** Grava o que falta, ate o teto. So para antes de encerrar. */
  close(timeoutMs: number): Promise<void>
}

export function startResponseTimeRecorder(config: {
  readonly store: ResponseTimeStore
  readonly onUnavailable: (error: unknown) => void
  readonly now?: () => number
  readonly flushEveryMs?: number
}): ResponseTimeRecorder {
  const { store, onUnavailable, now = Date.now } = config
  let pending = new Map<string, Map<string, number>>()
  let writing: Promise<void> | undefined
  let isUnavailable = false

  function add(key: string, field: string, count: number): void {
    const fields = pending.get(key) ?? new Map<string, number>()
    fields.set(field, (fields.get(field) ?? 0) + count)
    pending.set(key, fields)
    if (pending.size <= MAX_PENDING_HOURS) return
    const [oldest] = [...pending.keys()].sort()
    if (oldest !== undefined) pending.delete(oldest)
  }

  const onMeasurement = (message: unknown): void => {
    const { kind, name, durationMs } = message as Measurement
    add(hourKey(now()), `${kind}|${name}|${bucketOf(durationMs)}`, 1)
  }

  async function write(batch: Map<string, Map<string, number>>): Promise<void> {
    try {
      /* Tudo ou nada: metade gravada e devolvida seria contada duas vezes. */
      const commands = store.multi()
      for (const [key, fields] of batch) {
        for (const [field, count] of fields) commands.hincrby(key, field, count)
        commands.expire(key, KEPT_SECONDS)
      }
      await commands.exec()
      isUnavailable = false
    } catch (error) {
      for (const [key, fields] of batch) {
        for (const [field, count] of fields) add(key, field, count)
      }
      if (!isUnavailable) onUnavailable(error)
      isUnavailable = true
    }
  }

  /* Uma gravacao por vez: com o Redis fora, a do worker espera ele voltar, e a
     soma continua crescendo em memoria. */
  function flush(): Promise<void> {
    if (writing !== undefined) return writing
    if (pending.size === 0) return Promise.resolve()
    const batch = pending
    pending = new Map()
    writing = write(batch).finally(() => {
      writing = undefined
    })
    return writing
  }

  measurements.subscribe(onMeasurement)
  const timer = setInterval(() => void flush(), config.flushEveryMs ?? FLUSH_EVERY_MS)
  timer.unref()

  return {
    close: async (timeoutMs) => {
      clearInterval(timer)
      measurements.unsubscribe(onMeasurement)
      let deadline: NodeJS.Timeout | undefined
      await Promise.race([
        /* A que ja estava saindo, e depois o que entrou enquanto isso. */
        flush().then(flush),
        new Promise<void>((resolve) => {
          deadline = setTimeout(resolve, timeoutMs)
        }),
      ])
      clearTimeout(deadline)
    },
  }
}
