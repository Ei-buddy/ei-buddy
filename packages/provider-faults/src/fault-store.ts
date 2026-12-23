import type { Redis } from 'ioredis'
import { z } from 'zod'

/**
 * Onde a falha ligada fica escrita — NR-422.
 *
 * No Redis porque a api, o worker e o teste do navegador sao tres processos, e
 * os dois primeiros ja dependem dele. Cada chave tem prazo: o teste que morre no
 * meio nao deixa o ambiente quebrado para o proximo.
 */

export const PROVIDERS = ['payments', 'fiscal', 'banking', 'email', 'billing'] as const
export type Provider = (typeof PROVIDERS)[number]

/** O alvo que atinge todas as lojas de quem usa este Redis. */
export const EVERYONE = '*'

const MAX_DELAY_MS = 120_000

export const faultSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('down'), afterProcessing: z.boolean() }),
  z.object({ kind: z.literal('slow'), delayMs: z.number().int().positive().max(MAX_DELAY_MS) }),
])
export type Fault = z.infer<typeof faultSchema>

const PREFIX = 'provider-faults'

/** E-mail e o unico alvo digitado por gente, e o provedor nao diferencia caixa. */
const normalized = (target: string): string => target.trim().toLowerCase()

export const faultKey = (provider: Provider, target: string): string =>
  `${PREFIX}:fault:${provider}:${normalized(target)}`

export const hitsKey = (provider: Provider, target: string): string =>
  `${PREFIX}:hits:${provider}:${normalized(target)}`

export type ActiveFault = { readonly fault: Fault; readonly target: string }

/**
 * A falha que vale para esta chamada: a do alvo antes da geral.
 *
 * Valor que nao e uma falha valida conta como nenhuma: escrever errado no Redis
 * nao liga nem derruba nada.
 */
export async function readFault(
  redis: Pick<Redis, 'mget'>,
  provider: Provider,
  targets: readonly string[],
): Promise<ActiveFault | undefined> {
  const candidates = [...targets, EVERYONE]
  const values = await redis.mget(candidates.map((target) => faultKey(provider, target)))
  for (const [i, target] of candidates.entries()) {
    const fault = parseFault(values[i])
    if (fault !== undefined) return { fault, target }
  }
  return undefined
}

function parseFault(value: string | null | undefined): Fault | undefined {
  if (value === null || value === undefined) return undefined
  try {
    return faultSchema.safeParse(JSON.parse(value)).data
  } catch {
    return undefined
  }
}
