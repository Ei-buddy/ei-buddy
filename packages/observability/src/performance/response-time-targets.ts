import type { ResponseTimeKind } from './response-times.ts'

/**
 * AS METAS DE TEMPO, em um lugar so — NR-407.
 *
 * Copiadas de `docs/produto/requisitos-nao-funcionais.md`, e o teste confere uma
 * com a outra. Meta que nao esta la nao se inventa aqui: a rota, o provedor ou o
 * job sem meta aparece no p95 marcado como `no_target`.
 */

export type ResponseTimeTarget = {
  readonly p95Ms: number
  /** O requisito de onde o numero saiu. */
  readonly requirement: string
}

export const READ: ResponseTimeTarget = { p95Ms: 400, requirement: 'RNF-001' }
export const WRITE: ResponseTimeTarget = { p95Ms: 800, requirement: 'RNF-002' }
export const SALE: ResponseTimeTarget = { p95Ms: 1_500, requirement: 'RNF-003' }
export const REPORT: ResponseTimeTarget = { p95Ms: 3_000, requirement: 'RNF-007' }

/** Do que a lojista mandou ate a resposta sair, pelo tipo da resposta. */
export const BUDDY_TARGETS = {
  answer: { p95Ms: 5_000, requirement: 'RNF-006' },
  proposal: { p95Ms: 8_000, requirement: 'RNF-006' },
} as const satisfies Readonly<Record<string, ResponseTimeTarget>>

/** Esperam o modelo. A meta delas e a do Buddy, medida por resposta. */
const BUDDY_ROUTES = new Set(['POST /agent/messages', 'POST /webhooks/whatsapp'])
/** Relatorio de periodo: a RNF-007, e nao a leitura comum. */
const REPORT_ROUTE = /^GET \/relatorios\//
/** O Studio do Mastra, que so existe fora de producao, e rota que nao existe. */
const NOT_OURS = /^[A-Z]+ (\/api\/|unmatched$)/

function routeTarget(name: string): ResponseTimeTarget | undefined {
  if (BUDDY_ROUTES.has(name) || NOT_OURS.test(name)) return undefined
  if (name === 'POST /sales') return SALE
  if (REPORT_ROUTE.test(name)) return REPORT
  if (/^(GET|HEAD) /.test(name)) return READ
  return /^(POST|PUT|PATCH|DELETE) /.test(name) ? WRITE : undefined
}

export function responseTimeTarget(
  kind: ResponseTimeKind,
  name: string,
): ResponseTimeTarget | undefined {
  if (kind === 'route') return routeTarget(name)
  if (kind !== 'buddy') return undefined
  return Object.hasOwn(BUDDY_TARGETS, name)
    ? BUDDY_TARGETS[name as keyof typeof BUDDY_TARGETS]
    : undefined
}
