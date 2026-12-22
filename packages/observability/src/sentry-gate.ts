import { OPERADORES_DECLARADOS } from '@na-regua/contracts/declared-processors'

export type SentryDestination = {
  readonly dsn: string | undefined
  /** O do deploy (`dev`, `staging`, `production`), e nao o `NODE_ENV`. */
  readonly environment: string
}

const ENVIRONMENTS = ['development', 'test', 'dev', 'staging', 'production']

/** Ambiente desconhecido vale o mais restrito, que e onde o portao abaixo vale. */
export function sentryEnvironmentOr(value: string | undefined, fallback: string): string {
  return value !== undefined && ENVIRONMENTS.includes(value) ? value : fallback
}

/** A regiao se escolhe ao criar a conta e nao muda depois — ADR-0018. */
const EU_HOST = /\.de\.sentry\.io$/

/**
 * Por que o envio de erros esta desligado, ou `undefined` se pode ligar.
 *
 * O portao da FR-035: em producao so liga com a politica de privacidade que cita
 * o Sentry no ar. A politica sobe no mesmo deploy que esta lista, entao conferir
 * a lista e conferir a pagina — `politica-e-operadores.test.ts`, no web, prende
 * uma a outra.
 */
export function sentryOffReason(
  { dsn, environment }: SentryDestination,
  declaredProcessors: readonly string[] = OPERADORES_DECLARADOS,
): string | undefined {
  if (dsn === undefined) return 'SENTRY_DSN ausente'
  if (!URL.canParse(dsn)) return 'SENTRY_DSN nao e uma URL'

  const { protocol, hostname, username, pathname } = new URL(dsn)
  if (protocol !== 'https:' || username === '' || !/^\/\d+$/.test(pathname)) {
    return 'SENTRY_DSN fora do formato https://chave@oNNN.ingest.de.sentry.io/projeto'
  }
  if (!EU_HOST.test(hostname)) return 'SENTRY_DSN fora da regiao da Uniao Europeia'

  if (environment === 'production' && !declaredProcessors.includes('Sentry')) {
    return 'a politica de privacidade no ar ainda nao cita o Sentry (NR-402)'
  }
  return undefined
}
