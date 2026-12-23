import { allowedTags, RELEASE, transactionOf, UUID } from '../allowed-event.ts'
import type { ErrorContext } from '../error-reporter.ts'
import type { AlertArea, CriticalOperation } from './critical-operations.ts'
import type { ErrorIdentity } from './error-identity.ts'

/**
 * O texto que o time le no Discord — FR-013.
 *
 * Mesma regra do Sentry: so entra o que passou pela lista de `allowed-event.ts`.
 * Nome de loja, de pessoa, valor e a mensagem do erro nao tem como chegar aqui.
 */

export type MessageOrigin = {
  readonly service: 'api' | 'worker'
  readonly environment: string
  readonly release: string | undefined
  /** Endereco do site, para as telas da Plataforma. */
  readonly webUrl: string | undefined
  /** Ausente quando o Sentry esta desligado: o link levaria a nada. */
  readonly sentryOrgSlug: string | undefined
}

export const isOrgSlug = (slug: string | undefined): slug is string =>
  slug !== undefined && /^[a-z0-9][a-z0-9-]{0,60}$/.test(slug)

export type ErrorAlert =
  | { readonly kind: 'critical'; readonly operation: CriticalOperation }
  | { readonly kind: 'crash' }
  | { readonly kind: 'new-error' }

const ENVIRONMENT_LABEL: Readonly<Record<string, string>> = {
  production: 'produção',
  staging: 'homologação',
  dev: 'dev',
  development: 'desenvolvimento',
  test: 'teste',
}

const CONSEQUENCE: Readonly<Record<AlertArea, string>> = {
  sale: 'A loja tentou e o sistema deu erro. Confira com ela se a operação ficou registrada.',
  invoice: 'A nota pode não ter saído ou não ter sido atualizada.',
  charge: 'A cobrança ou o pagamento pode não ter sido registrado.',
}

function headline(alert: ErrorAlert, service: string): readonly [title: string, detail: string] {
  if (alert.kind === 'critical') {
    return [`Falha ao ${alert.operation.action}`, CONSEQUENCE[alert.operation.area]]
  }
  if (alert.kind === 'crash') {
    return [
      service === 'api' ? 'A api caiu' : 'O worker caiu',
      'O processo encerrou por causa de um erro, e o servidor tenta subir outro sozinho.',
    ]
  }
  return ['Erro novo', 'É a primeira vez que este erro aparece.']
}

export const environmentLabel = (environment: string): string =>
  ENVIRONMENT_LABEL[environment] ?? 'ambiente desconhecido'

const code = (label: string, value: string | undefined): readonly string[] =>
  value === undefined ? [] : [`${label}: \`${value}\``]

export function sentryIssuesUrl(orgSlug: string, query: string, statsPeriod: string): string {
  const search = new URLSearchParams({ query, statsPeriod })
  return `https://${orgSlug}.sentry.io/issues/?${search.toString()}`
}

function sentryLink({ sentryOrgSlug }: MessageOrigin, query: string): readonly string[] {
  if (sentryOrgSlug === undefined) return []
  return [`Sentry: <${sentryIssuesUrl(sentryOrgSlug, query, '24h')}>`]
}

function platformLink({ webUrl }: MessageOrigin, screen: 'filas' | 'auditoria'): readonly string[] {
  return webUrl === undefined ? [] : [`Plataforma: <${webUrl}/app/plataforma/${screen}>`]
}

export function errorAlertText(
  alert: ErrorAlert,
  identity: ErrorIdentity,
  context: ErrorContext,
  origin: MessageOrigin,
): string {
  const { level: _level, userId, ...rest } = context
  const tags = allowedTags({ service: origin.service, ...rest })
  const [title, detail] = headline(alert, origin.service)
  const search = (['requestId', 'jobRef', 'queue', 'service'] as const).find(
    (key) => tags[key] !== undefined,
  )
  const release =
    origin.release !== undefined && RELEASE.test(origin.release)
      ? origin.release.slice(0, 12)
      : undefined

  return [
    `**${title}** (${environmentLabel(origin.environment)}, ${origin.service})`,
    detail,
    '',
    ...code('Onde', transactionOf(tags)),
    ...code('Erro', `${identity.type}: ${identity.description}`),
    ...code('Código', identity.location),
    ...code('Loja', tags.companyId),
    ...code('Usuário', userId !== undefined && UUID.test(userId) ? userId : undefined),
    ...code('Venda ou mensagem', tags.jobRef),
    ...code('Requisição', tags.requestId),
    ...code('Versão', release),
    ...(search === undefined ? [] : sentryLink(origin, `${search}:${tags[search]}`)),
    ...platformLink(origin, tags.queue === undefined ? 'auditoria' : 'filas'),
  ].join('\n')
}

export function highErrorRateText(origin: MessageOrigin): string {
  return [
    `**Muitos erros na api** (${environmentLabel(origin.environment)})`,
    'Mais de 2% das respostas dos últimos 5 minutos foram erro do servidor.',
    '',
    ...sentryLink(origin, 'service:api'),
    ...platformLink(origin, 'auditoria'),
  ].join('\n')
}

export function stormText(origin: MessageOrigin): string {
  return [
    `**Vários erros diferentes ao mesmo tempo** (${environmentLabel(origin.environment)}, ${origin.service})`,
    'Os próximos não serão avisados um a um por alguns minutos. A lista completa está no log do servidor e no Sentry, se ele estiver ligado.',
    '',
    ...sentryLink(origin, `service:${origin.service}`),
    ...platformLink(origin, 'filas'),
  ].join('\n')
}
