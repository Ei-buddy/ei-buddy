import type { IncidentStore } from '../alerts/incident-log.ts'
import type { ResponseTimeStore } from '../performance/response-times.ts'

/** O pedaco do Redis que o tempo de resposta usa, em memoria. O de verdade e testado na api. */
export type MemoryStore = ResponseTimeStore & {
  readonly hashes: Map<string, Record<string, string>>
  /** `refuses` = recusa na hora; `hangs` = nunca responde. */
  failure: 'refuses' | 'hangs' | undefined
}

export function createMemoryStore(): MemoryStore {
  const hashes = new Map<string, Record<string, string>>()

  function commands(): ReturnType<ResponseTimeStore['multi']> {
    const queued: (() => unknown)[] = []
    const chain: ReturnType<ResponseTimeStore['multi']> = {
      hincrby: (key, field, increment) => {
        queued.push(() => {
          const hash = hashes.get(key) ?? {}
          hash[field] = String(Number(hash[field] ?? 0) + increment)
          hashes.set(key, hash)
        })
        return chain
      },
      expire: () => chain,
      hgetall: (key) => {
        queued.push(() => ({ ...hashes.get(key) }))
        return chain
      },
      exec: async () => {
        if (store.failure === 'refuses') throw new Error('ECONNREFUSED')
        if (store.failure === 'hangs') return new Promise<never>(() => undefined)
        return queued.map((command) => [null, command()])
      },
    }
    return chain
  }

  const store: MemoryStore = { hashes, failure: undefined, multi: commands, pipeline: commands }
  return store
}

/** As listas ordenadas por instante, em memoria. O Redis de verdade esta nos testes do worker. */
export function createIncidentMemory(): IncidentStore {
  const lists = new Map<string, Map<string, number>>()
  const listOf = (key: string): Map<string, number> => {
    const list = lists.get(key) ?? new Map<string, number>()
    lists.set(key, list)
    return list
  }
  return {
    zadd: async (key, _nx, score, member) => {
      if (!listOf(key).has(member)) listOf(key).set(member, score)
    },
    zrangebyscore: async (key, min, max) =>
      [...listOf(key)]
        .filter(([, score]) => score >= min && score < Number(max.slice(1)))
        .map(([member]) => member),
    zremrangebyscore: async (key, _min, max) => {
      for (const [member, score] of listOf(key)) if (score <= max) listOf(key).delete(member)
    },
  }
}
