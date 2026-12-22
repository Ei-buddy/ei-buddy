/**
 * Envio de erros sem dado pessoal — spec 014, ADR-0018.
 *
 * Este ponto de entrada nao carrega SDK nenhum e roda em qualquer lugar. O que
 * depende do Node esta em `@na-regua/observability/node`.
 */
export { createBeforeSend } from './allowed-event.js'
export type { ParseStack } from './allowed-event.js'
export { noopErrorReporter } from './error-reporter.js'
export type { ErrorContext, ErrorReporter } from './error-reporter.js'
export { sentryOffReason } from './sentry-gate.js'
export type { SentryDestination } from './sentry-gate.js'
