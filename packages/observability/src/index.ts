/**
 * Envio de erros sem dado pessoal — spec 014, ADR-0018.
 *
 * Este ponto de entrada nao carrega SDK nenhum e roda em qualquer lugar. O que
 * depende do Node esta em `@na-regua/observability/node`; o que roda na tela, em
 * `/client`; e a ponte do site com o Sentry, em `/relay`.
 *
 * Os imports daqui terminam em `.ts`, e nao em `.js` como nos outros pacotes: o
 * bundler do Next nao acha o `.ts` por tras de um `.js`, e o site usa este codigo
 * em tempo de execucao.
 */
export { buildAllowedEvent, createBeforeSend, reviewEvent } from './allowed-event.ts'
export type { ErrorEvent } from '@sentry/core'
export { parsePublishedStack } from './published-stack.ts'
export type { ParseStack } from './allowed-event.ts'
export { noopErrorReporter } from './error-reporter.ts'
export type { ErrorContext, ErrorReporter } from './error-reporter.ts'
export { sentryOffReason } from './sentry-gate.ts'
export type { SentryDestination } from './sentry-gate.ts'
