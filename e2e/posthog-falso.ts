/**
 * Para onde a api e o worker do E2E mandam os eventos de uso — NR-413. So o fluxo 19 sobe este
 * destino; nos outros ele esta fora do ar, e nada pode mudar por causa disso.
 */
export const POSTHOG_PORT = Number(process.env.E2E_POSTHOG_PORT ?? 3597)

export const USAGE_EVENTS_ENV = {
  USAGE_EVENTS_ENABLED: 'true',
  POSTHOG_PROJECT_KEY: 'phc_chave0de0mentira0para0teste',
  POSTHOG_HOST: `http://127.0.0.1:${POSTHOG_PORT}`,
}
