import { Redis } from 'ioredis'
import { hitsKey, readFault, type ActiveFault, type Provider } from './fault-store.js'
import { IN_TIME, type RealFailure } from './real-failures.js'

const HITS_TTL_MS = 60 * 60_000

/** Por onde toda chamada a um provedor falso passa. */
export type ProviderGate = {
  through<T>(
    provider: Provider,
    targets: readonly string[],
    process: () => Promise<T>,
    failure: RealFailure<T>,
  ): Promise<T>
  close(): void
}

export function createProviderGate(redisUrl: string): ProviderGate {
  const redis = new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 1 })
  /* Sem ouvinte o Node derruba o processo; o motivo ja sai no log de quem usa o Redis. */
  redis.on('error', () => undefined)

  /** Redis fora do ar e "nenhuma falha ligada": o controle nao cria falha propria. */
  async function activeFault(
    provider: Provider,
    targets: readonly string[],
  ): Promise<ActiveFault | undefined> {
    try {
      const active = await readFault(redis, provider, targets)
      if (active === undefined) return undefined
      const key = hitsKey(provider, active.target)
      await redis.multi().incr(key).pexpire(key, HITS_TTL_MS).exec()
      return active
    } catch {
      return undefined
    }
  }

  return {
    through: async (provider, targets, process, failure) => {
      const active = await activeFault(provider, targets)
      if (active === undefined) return process()

      const { fault } = active
      if (fault.kind === 'down') {
        if (fault.afterProcessing) await process()
        return failure.down(fault.afterProcessing)
      }

      /* O pedido chegou: processa agora, e e a resposta que demora. */
      const answer = await process()
      const outcome = await failure.slow(fault.delayMs)
      return outcome === IN_TIME ? answer : outcome
    },
    close: () => redis.disconnect(),
  }
}
