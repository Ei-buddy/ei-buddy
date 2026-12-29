import type { StackParser } from '@sentry/core'
import type { NodeClient, NodeOptions, Scope } from '@sentry/node'

export type SentryTransport = NonNullable<NodeOptions['transport']>

export type SentryClientConfig = {
  readonly dsn: string | undefined
  readonly environment: string
  /** O commit que gerou a imagem (`DEPLOY_TAG`). */
  readonly release: string | undefined
  /** So para teste: o destino no lugar da rede. */
  readonly transport?: SentryTransport
}

type Filters = Pick<NodeOptions, 'beforeSend' | 'beforeSendTransaction'>

const NOTHING_COLLECTED = {
  userInfo: false,
  cookies: false,
  httpHeaders: false,
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  frameContextLines: 0,
} satisfies NodeOptions['dataCollection']

/**
 * Um `NodeClient` isolado, e nao `Sentry.init` — NR-401, NR-407.
 *
 * O `init` le o ambiente (`SENTRY_TRACES_SAMPLE_RATE`, `SENTRY_SPOTLIGHT`...),
 * instala integracoes que copiam a requisicao e vira o cliente global que qualquer
 * biblioteca alcanca. A instrumentacao dele tambem poe nos spans a URL com id, a
 * busca e o SQL. Aqui so sai o que alguem mandou, e depois de passar pela lista.
 *
 * Quem o cria da o filtro do que vai mandar; o tipo de evento sem filtro nao sai.
 * Erros e tracos tem um cliente cada: a fila de envio e por cliente, e traco enfileirado
 * num Sentry lento nao pode tomar o lugar de um erro.
 */
export async function createSentryClient(
  config: SentryClientConfig,
  filtersFor: (stackParser: StackParser) => Filters,
): Promise<{ readonly client: NodeClient; readonly newScope: () => Scope }> {
  /* So com chave: sem ela, ninguem paga a carga do SDK na subida. */
  const { NodeClient, Scope, defaultStackParser, makeNodeTransport } = await import('@sentry/node')

  const client = new NodeClient({
    dsn: config.dsn,
    environment: config.environment,
    release: config.release,
    transport: config.transport ?? makeNodeTransport,
    stackParser: defaultStackParser,
    integrations: [],
    beforeSend: () => null,
    beforeSendTransaction: () => null,
    ...filtersFor(defaultStackParser),
    dataCollection: NOTHING_COLLECTED,
    includeServerName: false,
    maxBreadcrumbs: 0,
    sendClientReports: false,
    enableRuntimeChannelInjection: false,
    traceLifecycle: 'static',
  })
  return { client, newScope: () => new Scope() }
}
