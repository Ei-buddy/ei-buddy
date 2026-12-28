import { ambienteDoAsaas, criarProvedorDeAssinaturaAsaas } from '@na-regua/billing'
import { criarEnvioDeEmail, type MensagemDeEmail } from '@na-regua/email'
import {
  criarBaixadorDeXmlFocus,
  criarEmissorFalsoComGuarda,
  criarEmissorFocusNfe,
  criarEmissorNfsenFalso,
  criarEmissorNfsenFocus,
  type InvoiceStore,
  type OnInvoiceIssued,
} from '@na-regua/fiscal'
import {
  createCompanyMetrics,
  createConversationPurgeRepository,
  createLowStockNotices,
  createSubscriptionNotices,
  createSubscriptionRepository,
  createFiscalCredentials,
  createInvoiceStore,
  createInvoiceXmlArchive,
  createSaleFiscalReader,
  createServiceInvoiceRepository,
  createUsageMeasurement,
  getClient,
  lerChaveDeSegredo,
  listCompaniesWithPendingInvoices,
  listCompanyIds,
} from '@na-regua/db'
import {
  createUsageRecorder,
  InMemoryInvoices,
  recordInvoiceOutcome,
  type SendWeeklyDigestDeps,
  type UsageRecorder,
  type WeeklyDigestContentDeps,
} from '@na-regua/core'
import { createUsageEvents, type UsageEvents } from '@na-regua/usage-events'
import { createFakeMessageSender } from '@na-regua/whatsapp'
import { motivoDoErro } from '@na-regua/contracts'
import type { Queue } from 'bullmq'
import type { Redis } from 'ioredis'
import { FUSO } from './agenda.js'
import type { ConsumerDeps, OverdueReader } from './consumers/types.js'
import { loadWorkerEnv, sentryEnvironment } from '@na-regua/env'
import {
  createDiscordChannel,
  createErrorReporter,
  createPerformanceMonitor,
  createTeamAlerts,
  discordOffReason,
  environmentLabel,
  isOrgSlug,
  queueTrace,
  readIncidents,
  readResponseTimes,
  sentryIssuesUrl,
  withEmailDelivery,
  type ErrorReporting,
  type PerformanceMonitor,
  type ResponseTimeStore,
  type TeamAlerts,
  type TeamAlertsConfig,
  type TeamChannel,
} from '@na-regua/observability/node'
import { log } from './logging.js'
import { QUEUES, type QueueName } from './queues.js'
import { createWeeklyDigestLog } from './weekly-digest-log.js'

/**
 * RAIZ DE COMPOSICAO do worker.
 *
 * Como no `api`, este e o unico arquivo autorizado a conhecer adapters. Os
 * consumidores recebem portas e nao sabem quem esta do outro lado — e o que
 * permite testa-los sem Redis, sem SEFAZ e sem WhatsApp.
 *
 * **Os adapters sao os FALSOS por enquanto** (NR-040, NR-043, NR-045
 * entregaram porta + adapter falso; os reais sao NR-042, NR-044, NR-046, todos
 * bloqueados por decisao de provedor). Isso e proposital e nao gambiarra: o
 * adapter falso existe para o resto do sistema poder ser construido e testado
 * antes de a decisao sair. Trocar por real e trocar esta linha.
 */

/**
 * Leitor de vencidos ainda sem implementacao.
 *
 * Precisa do banco, e `packages/db` nao expoe repositorio nenhum — so
 * `getClient`, `migrate`, `withTenant` e o guarda de RLS. Nenhuma tarefa do
 * ledger cria esses repositorios, e isso ja esta registrado no ledger como
 * pendencia de planejamento.
 *
 * Devolve lista vazia e **avisa em cada varredura**, em vez de fingir que
 * varreu. Uma varredura silenciosa que nunca cobra ninguem e pior que uma que
 * grita: a primeira parece funcionar.
 */
const leitorDeVencidosPendente: OverdueReader = {
  listOverdue: async (hoje) => {
    log('warn', 'varredura de cobranca sem leitor de vencidos: nada foi cobrado', {
      hoje,
      motivo: 'packages/db nao expoe repositorio — ver task-ledger.md',
    })
    return []
  },
}

/* Validado uma vez, aqui na raiz de composicao — NR-006. */
const env = loadWorkerEnv()

/**
 * Queda e lentidao simuladas nos provedores falsos — NR-422.
 *
 * `import()` e nao `import`: a imagem de deploy nao tem o codigo, e so quem
 * pediu (`PROVIDER_FAULTS=1`, recusada em producao) o carrega.
 */
const providerFaults =
  env.NODE_ENV !== 'production' && env.PROVIDER_FAULTS
    ? (await import('@na-regua/provider-faults')).createProviderFaults({ redisUrl: env.REDIS_URL })
    : undefined

/** Para onde vao os erros inesperados — spec 014. Sem chave, para lugar nenhum. */
export function buildErrorReporting(): Promise<ErrorReporting> {
  return createErrorReporter({
    service: 'worker',
    dsn: env.SENTRY_DSN,
    environment: sentryEnvironment(env),
    release: env.DEPLOY_TAG,
  })
}

/** Os alertas imediatos no Discord — NR-405. Sem webhook, nenhum. */
export function buildTeamAlerts(
  sentry: ErrorReporting,
  store: TeamAlertsConfig['store'],
): TeamAlerts {
  return createTeamAlerts({
    service: 'worker',
    environment: sentryEnvironment(env),
    release: env.DEPLOY_TAG,
    webhookUrl: env.DISCORD_ALERTS_WEBHOOK_URL,
    webUrl: env.WEB_URL,
    sentryOrgSlug: sentry.offReason === undefined ? env.SENTRY_ORG_SLUG : undefined,
    store,
    log,
  })
}

/** O tempo de cada fila e de cada provedor, e o traco — NR-407. */
export function buildPerformanceMonitor(store: ResponseTimeStore): Promise<PerformanceMonitor> {
  return createPerformanceMonitor({
    service: 'worker',
    dsn: env.SENTRY_DSN,
    environment: sentryEnvironment(env),
    release: env.DEPLOY_TAG,
    tracesSampleRate: env.SENTRY_TRACES_SAMPLE_RATE,
    store,
    log: (message, fields) => log('warn', message, fields),
  })
}

export type UsageRecording = Pick<UsageEvents, 'offReason' | 'close'> & {
  /** Ausente quando nada pode ser medido. */
  readonly recorder?: UsageRecorder
}

/**
 * Os eventos de uso que so o worker conhece: a nota autorizada e a recusada —
 * NR-413. O mesmo envio, o mesmo portao e o mesmo interruptor da api. Sem banco nao
 * ha como saber se a loja pediu para nao ser medida, e entao nao se mede.
 */
export async function buildUsageRecording(): Promise<UsageRecording> {
  const usageEvents = await createUsageEvents({
    isEnabled: env.USAGE_EVENTS_ENABLED,
    projectKey: env.POSTHOG_PROJECT_KEY,
    host: env.POSTHOG_HOST,
    environment: sentryEnvironment(env),
    log: (message, fields) => log('warn', message, fields),
  })
  if (usageEvents.offReason !== undefined) return usageEvents
  if (env.DATABASE_URL === undefined) {
    return { offReason: 'DATABASE_URL ausente', close: usageEvents.close }
  }

  const recorder = createUsageRecorder({
    usageEvents: usageEvents.sink,
    usageMeasurement: createUsageMeasurement(getClient(env.DATABASE_URL)),
  })
  return {
    recorder,
    close: async (timeoutMs) => {
      await recorder.settle(timeoutMs)
      await usageEvents.close(timeoutMs)
    },
  }
}

/**
 * O envio que LANCA: so conta como avisado o que saiu de verdade. O de log nao e
 * provedor externo, e por isso nao e medido.
 */
function montarEnvioDeEmail(): { readonly send: (mensagem: MensagemDeEmail) => Promise<void> } {
  const montado = criarEnvioDeEmail(env)
  const envio = providerFaults?.email(montado) ?? montado
  if (envio.mode === 'log') return { send: envio.enviarOuFalhar }
  return { send: (mensagem) => withEmailDelivery(() => envio.enviarOuFalhar(mensagem)) }
}

/**
 * Expurgo sem banco: devolve zero e avisa, em vez de fingir que rodou contra
 * dado de producao. Mesmo molde do leitor de vencidos pendente.
 */
const expurgoSemBanco: Pick<ConsumerDeps, 'conversations' | 'listTenantIds'> = {
  conversations: {
    deleteMessagesOlderThan: async () => 0,
    closeConversationsWithoutMessages: async () => 0,
  },
  listTenantIds: async () => {
    log('warn', 'expurgo de conversa sem banco: nada foi apagado', {
      motivo: 'DATABASE_URL ausente — repositorio de expurgo nao montado',
    })
    return []
  },
}

function montarExpurgo(): Pick<ConsumerDeps, 'conversations' | 'listTenantIds'> {
  if (env.DATABASE_URL === undefined) return expurgoSemBanco

  const sql = getClient(env.DATABASE_URL)
  return {
    conversations: createConversationPurgeRepository(sql),
    /* companies e a raiz do tenant; sem deleted_at no catalogo. Nao usa
       BYPASSRLS nem SELECT cru — list_company_ids (SECURITY DEFINER, so id). */
    listTenantIds: () => listCompanyIds(sql),
  }
}

/**
 * O emissor de nota — DEC-004, NR-042.
 *
 * `fake` nao emite nada. `focusnfe` fala com o provedor de verdade, e para
 * isso precisa do banco (credenciais cifradas por lojista) e da chave que as
 * decifra.
 *
 * A falta de qualquer um dos dois LANCA, e nao cai no falso em silencio: um
 * worker que acha estar emitindo e nao esta e a pior falha possivel aqui — o
 * lojista vende, ve "nota emitida" e descobre meses depois, com o contador, que
 * nunca saiu documento nenhum.
 */
/** O emissor, e o pedido gravado que ele obedece — TRI-038. */
function montarNfce(
  usage: UsageRecorder | undefined,
): Pick<ConsumerDeps, 'invoices' | 'invoiceRequests' | 'pendingInvoices' | 'usage'> {
  if (env.DATABASE_URL === undefined) {
    const inMemory = new InMemoryInvoices()
    return { invoices: montarEmissor(inMemory, usage), invoiceRequests: inMemory, usage }
  }

  const sql = getClient(env.DATABASE_URL)
  const store = createInvoiceStore(sql, env.FISCAL_AMBIENTE)
  return {
    invoices: montarEmissor(store, usage),
    invoiceRequests: store,
    pendingInvoices: {
      sales: createSaleFiscalReader(sql),
      listCompanies: () => listCompaniesWithPendingInvoices(sql, env.FISCAL_AMBIENTE),
    },
    usage,
  }
}

function montarEmissor(
  store: InvoiceStore,
  usage: UsageRecorder | undefined,
): ConsumerDeps['invoices'] {
  const onIssued: OnInvoiceIssued = (request, result) =>
    recordInvoiceOutcome(
      usage,
      {
        companyId: request.companyId,
        userId: request.requestedBy ?? null,
        now: new Date(),
        requestedAt: new Date(request.requestedAt),
      },
      result.status,
    )

  if (env.FISCAL_PROVIDER === 'fake') {
    /* Com banco, o falso GUARDA a nota: a api e a tela a enxergam, e a emissao
       funciona de ponta a ponta sem credencial nenhuma — NR-265. */
    return criarEmissorFalsoComGuarda(store, providerFaults?.invoices, onIssued)
  }

  if (env.DATABASE_URL === undefined || env.SECRETS_KEY === undefined) {
    throw new Error(
      'FISCAL_PROVIDER=focusnfe exige DATABASE_URL e SECRETS_KEY. ' +
        'Sem elas nao ha como ler o token do lojista, e emitir em nome dele seria impossivel.',
    )
  }

  const sql = getClient(env.DATABASE_URL)
  /* `lerChaveDeSegredo` recusa chave curta ou placeholder — ver secret-box.ts. */
  const chave = lerChaveDeSegredo(env.SECRETS_KEY)

  return criarEmissorFocusNfe({
    ambiente: env.FISCAL_AMBIENTE,
    credenciais: createFiscalCredentials(sql, chave, { ambiente: env.FISCAL_AMBIENTE }),
    store,
    onIssued,
  })
}

/**
 * A varredura de assinatura — RF-111, RF-117, NR-063.
 *
 * `undefined` quando falta o banco OU quando os prazos nao estao no ambiente.
 * Os prazos sao a QST-002: varrer sem politica exigiria inventar quantos dias
 * dura o teste, e o job estaria bloqueando lojas por um numero que ninguem
 * escolheu. O consumidor devolve `skipped` e diz por que.
 *
 * Os quatro andam juntos pelo mesmo motivo da api: meia politica seria um
 * teste que comeca e nunca avisa que vai acabar.
 */
function montarVarreduraDeAssinatura(): ConsumerDeps['assinatura'] {
  const { BILLING_TRIAL_DAYS, BILLING_TRIAL_WARNING_DAYS, BILLING_GRACE_DAYS } = env

  if (
    env.DATABASE_URL === undefined ||
    BILLING_TRIAL_DAYS === undefined ||
    BILLING_TRIAL_WARNING_DAYS === undefined ||
    BILLING_GRACE_DAYS === undefined
  ) {
    return undefined
  }

  const sql = getClient(env.DATABASE_URL)
  return {
    subscriptions: createSubscriptionRepository(sql),
    politica: {
      diasDeTeste: BILLING_TRIAL_DAYS,
      diasDeAvisoDoFimDoTeste: BILLING_TRIAL_WARNING_DAYS,
      diasDeTolerancia: BILLING_GRACE_DAYS,
      diasDeAvisoDoBloqueio: env.BILLING_BLOCK_WARNING_DAYS ?? 0,
    },
    /* Quem pagou nao e bloqueado: antes de o relogio decidir, a varredura
       pergunta ao Asaas o que a loja deve. Sem a chave, so o relogio. */
    ...(env.ASAAS_API_KEY === undefined
      ? {}
      : {
          provider: criarProvedorDeAssinaturaAsaas({
            ambiente: ambienteDoAsaas(env),
            apiKey: env.ASAAS_API_KEY,
          }),
        }),
    avisar: {
      notices: createSubscriptionNotices(sql),
      email: montarEnvioDeEmail(),
      webUrl: env.WEB_URL,
    },
  }
}

/**
 * A NFS-e nacional — DEC-031, NR-241.
 *
 * O emissor segue o mesmo criterio da NFC-e: `fake` nao fala com ninguem, e
 * `focusnfe` exige banco e chave (a falta LANCA, pelo mesmo motivo). Sem banco
 * no modo falso, os jobs saem como `skipped`: nao ha onde lembrar da nota.
 *
 * A consulta de novo entra na fila com atraso, e SEM `jobId` fixo: a nota
 * rejeitada e pedida de novo abre outra sequencia de consultas, e um id
 * repetido faria o BullMQ ignorar a nova (ele guarda os concluidos por 24 h).
 * Consulta a mais nao faz mal — a de uma nota que ja saiu de "processando"
 * termina sem perguntar nada ao provedor.
 */
function montarNfse(
  queues: Map<QueueName, Queue>,
  usage: UsageRecorder | undefined,
): ConsumerDeps['nfse'] {
  if (env.DATABASE_URL === undefined) {
    if (env.FISCAL_PROVIDER === 'fake') return undefined
    throw new Error('FISCAL_PROVIDER=focusnfe exige DATABASE_URL para a NFS-e.')
  }

  const sql = getClient(env.DATABASE_URL)
  let issuer: NonNullable<ConsumerDeps['nfse']>['issuer']
  if (env.FISCAL_PROVIDER === 'fake') {
    const falso = criarEmissorNfsenFalso()
    issuer = providerFaults?.serviceInvoices(falso) ?? falso
  } else {
    if (env.SECRETS_KEY === undefined) {
      throw new Error('FISCAL_PROVIDER=focusnfe exige SECRETS_KEY para a NFS-e.')
    }
    issuer = criarEmissorNfsenFocus({
      ambiente: env.FISCAL_AMBIENTE,
      credenciais: createFiscalCredentials(sql, lerChaveDeSegredo(env.SECRETS_KEY), {
        ambiente: env.FISCAL_AMBIENTE,
      }),
    })
  }

  return {
    nfse: createServiceInvoiceRepository(sql, env.FISCAL_AMBIENTE),
    issuer,
    queue: {
      enqueueCheck: async (check, delayMs) => {
        const fila = queues.get(QUEUES.serviceInvoiceCheck)
        if (fila === undefined) throw new Error(`Fila desconhecida: ${QUEUES.serviceInvoiceCheck}`)
        await fila.add(QUEUES.serviceInvoiceCheck, check, { delay: delayMs, ...queueTrace() })
      },
    },
    now: () => new Date(),
    usage,
  }
}

/**
 * A guarda do XML das notas — RNF-037, NR-267. So com o provedor de verdade: o
 * emissor falso ja entrega o documento inteiro.
 */
function montarGuardaDoXml(): ConsumerDeps['xml'] {
  if (
    env.FISCAL_PROVIDER === 'fake' ||
    env.DATABASE_URL === undefined ||
    env.SECRETS_KEY === undefined
  ) {
    return undefined
  }
  const sql = getClient(env.DATABASE_URL)
  return {
    archive: createInvoiceXmlArchive(sql, env.FISCAL_AMBIENTE),
    downloader: criarBaixadorDeXmlFocus({
      ambiente: env.FISCAL_AMBIENTE,
      credenciais: createFiscalCredentials(sql, lerChaveDeSegredo(env.SECRETS_KEY), {
        ambiente: env.FISCAL_AMBIENTE,
      }),
    }),
  }
}

/** O resumo de estoque baixo — RF-026, NR-272. So depende do banco e do e-mail. */
function montarResumoDeEstoque(): ConsumerDeps['estoqueBaixo'] {
  if (env.DATABASE_URL === undefined) return undefined
  const sql = getClient(env.DATABASE_URL)
  return {
    stock: createLowStockNotices(sql),
    recipients: createSubscriptionNotices(sql),
    email: montarEnvioDeEmail(),
    webUrl: env.WEB_URL,
  }
}

/** De onde sai o resumo da semana — NR-406. Serve ao envio e ao comando manual. */
export function buildWeeklyDigestContent(redis: Redis): WeeklyDigestContentDeps {
  const { DATABASE_URL, SENTRY_DSN, SENTRY_ORG_SLUG } = env
  const webUrl = env.WEB_URL.replace(/\/+$/, '')
  const sql = DATABASE_URL === undefined ? undefined : getClient(DATABASE_URL)
  return {
    timeZone: FUSO,
    sources: {
      incidents: (period) => readIncidents(redis, period),
      responseTimes: (period) => readResponseTimes(redis, period),
    },
    usage:
      sql === undefined
        ? undefined
        : { companyMetrics: createCompanyMetrics(sql), listCompanyIds: () => listCompanyIds(sql) },
    origin: {
      environment: environmentLabel(sentryEnvironment(env)),
      links: {
        metrics: `${webUrl}/app/plataforma/metricas`,
        queues: `${webUrl}/app/plataforma/filas`,
        ...(SENTRY_DSN !== undefined && isOrgSlug(SENTRY_ORG_SLUG)
          ? { newErrors: sentryIssuesUrl(SENTRY_ORG_SLUG, 'firstSeen:-7d', '14d') }
          : {}),
      },
    },
    onSourceFailure: (source, error) =>
      log('warn', 'fonte do resumo da semana nao respondeu', {
        source,
        motivo: motivoDoErro(error),
      }),
  }
}

/** O canal do time, ou por que ele esta desligado: a mesma regra dos alertas. */
export function buildTeamChannel(): TeamChannel | { readonly offReason: string } {
  const webhookUrl = env.DISCORD_ALERTS_WEBHOOK_URL
  const offReason = discordOffReason(webhookUrl, sentryEnvironment(env))
  if (webhookUrl === undefined || offReason !== undefined) {
    return { offReason: offReason ?? 'DISCORD_ALERTS_WEBHOOK_URL ausente' }
  }
  return createDiscordChannel({ webhookUrl })
}

/**
 * Sozinho, so em producao: a VM de dev le o mesmo secret, e seriam dois resumos
 * por semana no canal. E a regra do "erro novo" da NR-405. O comando manual vale
 * em qualquer ambiente.
 */
function buildWeeklyDigest(redis: Redis): SendWeeklyDigestDeps | { readonly offReason: string } {
  if (sentryEnvironment(env) !== 'production') {
    return { offReason: 'o resumo da semana so sai sozinho em producao' }
  }
  const channel = buildTeamChannel()
  if ('offReason' in channel) return channel
  return {
    ...buildWeeklyDigestContent(redis),
    channel,
    digestLog: createWeeklyDigestLog(redis),
  }
}

export function montarDeps(
  queues: Map<QueueName, Queue>,
  redis: Redis,
  usage?: UsageRecorder,
): ConsumerDeps {
  const expurgo = montarExpurgo()
  return {
    ambienteFiscal: env.FISCAL_AMBIENTE,
    ...montarNfce(usage),
    messages: createFakeMessageSender(),
    overdue: leitorDeVencidosPendente,
    enqueue: {
      add: async (queue, payload) => {
        const fila = queues.get(queue as QueueName)
        if (fila === undefined) {
          /* Fila desconhecida e defeito de programacao, nao condicao de
             execucao: melhor estourar aqui do que enfileirar no vazio. */
          throw new Error(`Fila desconhecida: ${queue}`)
        }
        await fila.add(queue, payload, queueTrace())
      },
    },
    now: () => new Date(),
    conversations: expurgo.conversations,
    listTenantIds: expurgo.listTenantIds,
    assinatura: montarVarreduraDeAssinatura(),
    nfse: montarNfse(queues, usage),
    xml: montarGuardaDoXml(),
    estoqueBaixo: montarResumoDeEstoque(),
    weeklyDigest: buildWeeklyDigest(redis),
  }
}
