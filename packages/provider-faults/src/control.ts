import { Redis } from 'ioredis'
import { EVERYONE, faultKey, faultSchema, hitsKey, PROVIDERS } from './fault-store.js'
import type { Fault, Provider } from './fault-store.js'

/**
 * O lado do TESTE: liga e desliga a falha com o sistema no ar — NR-422.
 *
 * So fala com o Redis, e por isso serve ao Playwright sem carregar adapter
 * nenhum. Quem obedece e o processo que subiu com `PROVIDER_FAULTS=1`; sem ele
 * nada acontece, e `hits` fica em zero.
 */

export { EVERYONE } from './fault-store.js'
export type { Provider } from './fault-store.js'

const DEFAULT_TTL_MS = 10 * 60_000

export type FaultOptions = {
  /** Depois disto o provedor volta sozinho. Padrao: 10 minutos. */
  readonly ttlMs?: number
}

export type DownOptions = FaultOptions & {
  /** O provedor fez o que foi pedido, e a resposta se perdeu no caminho. */
  readonly afterProcessing?: boolean
}

export type ProviderFaultsControl = {
  /**
   * Fora do ar: conexao recusada.
   *
   * `target` e a loja (`companyId`); em `email`, o endereco de destino. Com
   * `EVERYONE`, todas as lojas — nao use com testes em paralelo.
   */
  goDown(provider: Provider, target: string, options?: DownOptions): Promise<void>
  /**
   * Lento: responde depois de `delayMs`. Acima do prazo do adapter verdadeiro,
   * quem chamou desiste, mas o provedor processou.
   */
  slowDown(
    provider: Provider,
    target: string,
    delayMs: number,
    options?: FaultOptions,
  ): Promise<void>
  comeBack(provider: Provider, target: string): Promise<void>
  /** Quantas chamadas a falha atingiu desde que foi ligada. */
  hits(provider: Provider, target: string): Promise<number>
  /** Desliga o que ESTE controle ligou e fecha a conexao. */
  close(): Promise<void>
}

export async function connectProviderFaults(
  redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379',
): Promise<ProviderFaultsControl> {
  const redis = new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 1 })
  await redis.connect()
  const ownKeys = new Set<string>()

  async function turnOn(
    provider: Provider,
    target: string,
    fault: Fault,
    ttlMs = DEFAULT_TTL_MS,
  ): Promise<void> {
    assertTarget(provider, target)
    const key = faultKey(provider, target)
    const value = JSON.stringify(faultSchema.parse(fault))
    await redis.del(hitsKey(provider, target))
    await redis.set(key, value, 'PX', ttlMs)
    ownKeys.add(key)
  }

  return {
    goDown: (provider, target, { afterProcessing = false, ttlMs } = {}) =>
      turnOn(provider, target, { kind: 'down', afterProcessing }, ttlMs),

    slowDown: (provider, target, delayMs, { ttlMs } = {}) =>
      turnOn(provider, target, { kind: 'slow', delayMs }, ttlMs),

    comeBack: async (provider, target) => {
      assertTarget(provider, target)
      const key = faultKey(provider, target)
      await redis.del(key)
      ownKeys.delete(key)
    },

    hits: async (provider, target) => {
      assertTarget(provider, target)
      return Number((await redis.get(hitsKey(provider, target))) ?? 0)
    },

    close: async () => {
      if (ownKeys.size > 0) await redis.del([...ownKeys])
      ownKeys.clear()
      await redis.quit()
    },
  }
}

/** Alvo vazio nao vira "todas as lojas": seria a falha de um teste em outro. */
function assertTarget(provider: Provider, target: string): void {
  if (!PROVIDERS.includes(provider)) throw new Error(`Provedor desconhecido: ${String(provider)}.`)
  if (typeof target !== 'string' || target.trim() === '') {
    throw new Error(`Diga de qual loja e a falha, ou use EVERYONE ('${EVERYONE}').`)
  }
}
