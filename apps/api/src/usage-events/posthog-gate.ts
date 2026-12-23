import { OPERADORES_DECLARADOS } from '@na-regua/contracts'

export type PostHogDestination = {
  /** O interruptor geral (`USAGE_EVENTS_ENABLED`). */
  readonly isEnabled: boolean
  readonly projectKey: string | undefined
  /** Ausente = a Uniao Europeia. */
  readonly host: string | undefined
  /** O do deploy, o mesmo do Sentry (`sentryEnvironment`). */
  readonly environment: string
}

/** A regiao se escolhe ao criar a conta e nao muda depois — ADR-0018. */
export const POSTHOG_EU_HOST = 'https://eu.i.posthog.com'

/** `phc_` so envia evento. `phx_` e `phs_` leem e apagam, e nao tem o que fazer aqui. */
const PROJECT_KEY = /^phc_[\w-]{20,}$/
const LOCAL_HOST = /^(127\.0\.0\.1|localhost)$/

function isLocal(host: string): boolean {
  return URL.canParse(host) && LOCAL_HOST.test(new URL(host).hostname)
}

/**
 * Por que os eventos de uso estao desligados, ou `undefined` se podem sair.
 *
 * O portao da FR-035 e o mesmo do Sentry (`sentryOffReason`): em producao so liga
 * com a politica de privacidade que cita o PostHog no ar.
 *
 * A chave nao diz a regiao dela, mas o endereco e so o da Uniao Europeia: uma
 * chave de outra regiao e recusada la, e nada fica guardado fora.
 */
export function posthogOffReason(
  { isEnabled, projectKey, host, environment }: PostHogDestination,
  declaredProcessors: readonly string[] = OPERADORES_DECLARADOS,
): string | undefined {
  if (!isEnabled) return 'USAGE_EVENTS_ENABLED nao esta em true'
  if (projectKey === undefined) return 'POSTHOG_PROJECT_KEY ausente'
  if (!PROJECT_KEY.test(projectKey)) {
    return 'POSTHOG_PROJECT_KEY fora do formato phc_..., a chave de envio do projeto'
  }

  const isProduction = environment === 'production'
  const isAllowedHost =
    host === undefined || host === POSTHOG_EU_HOST || (!isProduction && isLocal(host))
  if (!isAllowedHost) return 'POSTHOG_HOST fora da regiao da Uniao Europeia'

  if (isProduction && !declaredProcessors.includes('PostHog')) {
    return 'a politica de privacidade no ar ainda nao cita o PostHog (NR-402)'
  }
  return undefined
}
