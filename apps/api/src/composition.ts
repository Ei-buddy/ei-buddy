/**
 * RAIZ DE COMPOSICAO.
 *
 * Este e o UNICO arquivo de apps/api autorizado a importar `@na-regua/db` e os
 * adapters. Ele monta o grafo de dependencias e injeta tudo em core.
 * Ver docs/arquitetura/principios.md#matriz-de-imports-permitidos
 *
 * Se um import de `db` ou de adapter aparecer fora daqui, a verificacao de
 * fronteiras na CI barra o PR — e com razao.
 */
import { randomUUID } from 'node:crypto'
import {
  buildDre,
  buildRevenueByMonth,
  checkCustomerWalletByQuery,
  checkStock,
  checkStockByQuery,
  comTaxasDaLoja,
  createDefaultSaleSettings,
  createPayable,
  createReceivable,
  deleteCustomer,
  deleteProduct,
  listPayables,
  listReceivables,
  listSales,
  adjustStock,
  cancelSale,
  createAppointment,
  listDayAppointments,
  abrirCanal,
  rankCustomers,
  rankProducts,
  registerCustomer,
  registerProductWithStock,
  registerSale,
  resolveCustomerRef,
  resolveProductRef,
  searchCustomers,
  searchProducts,
  sendCustomerCharge,
  settlePayable,
  settleReceivable,
  updateCustomer,
  updateProduct,
  createUsageRecorder,
  noopUsageEventSink,
} from '@na-regua/core'
import { processMessage, type PeerDirectory as AgentPeerDirectory } from '@na-regua/agent'
import { criarRemetenteMeta } from '@na-regua/whatsapp'
import {
  createAgentRuntime,
  FixturePeerDirectory,
  loadStudioPresets,
  type AgentRuntime,
  type AgentUseCases,
  type CreateBuddyBrainOptions,
} from '@na-regua/agent'
import type { AgendaDeps } from './routes/agenda.js'
import type { OrcamentosDeps } from './routes/orcamentos.js'
import type { CaixaDeps } from './routes/caixa.js'
import type { ComprasDeps } from './routes/compras.js'
import type {
  IdentityAccountEditor,
  IdentityPhoneChanger,
  IdentityProvider,
  IdentityRegistrar,
  ManualChargeDeps,
  PartnerApplicantNotice,
  PendingInvoiceDeps,
  PartnerApplicationAlert,
  PasswordSetter,
  PlatformQueues,
  UsageEventDeletionDeps,
  UsageEventSink,
  UsageEventsDeps,
} from '@na-regua/core'
import type { AuthRouteDeps } from './routes/auth.js'
import type { LegalRouteDeps } from './routes/legal.js'
import { agentFailureReporter, paymentLinkFailureLog } from './plugins/error-reporting.js'
import { buscarRotulosDoOperador, type RotulosDoOperador } from './rotulos-do-operador.js'
import type { PrivacidadeDeps } from './routes/privacidade.js'
import { criarPacoteDeExportacao } from './pacote-de-exportacao.js'
import { createArquivosEmDisco } from './arquivos-em-disco.js'
import type { ArquivosDeps } from './routes/arquivos.js'
import { IdentidadeBetterAuth } from './identidade-better-auth.js'
import { IdentidadeEmArquivo } from './identidade-em-arquivo.js'
import { createReminderScheduler } from './reminder-scheduler.js'
import {
  assertRlsEnforced,
  checkConnection,
  closeConnection,
  createAppointmentRepository,
  createBankTransactionWriter,
  createChargeLog,
  createChartOfAccountsRepository,
  createFixedCostPayableGenerator,
  createFixedCostRepository,
  createVariableCostRepository,
  createBankAccountRepository,
  createCashRegister,
  createDelinquencyQueries,
  createConnectionRequests,
  createCrmRepository,
  createInventoryHistory,
  createRestockQueries,
  createPaymentFeeSettingsRepository,
  createSupplierRepository,
  createInventoryQueries,
  createInventoryUnitOfWork,
  createPurchaseQueries,
  createPurchaseUnitOfWork,
  createQuoteRepository,
  createReportRepository,
  createAuditQueries,
  createAuditTrail,
  createDataSubjectRepository,
  createExportSource,
  createFileRepository,
  createLoginThrottle,
  createPlatformAdminAccess,
  createSupportAlertDirectory,
  createSupportInboxRepository,
  createPlatformAuditQueries,
  createPlatformMetrics,
  createSessionIssuer,
  createSettlementQueries,
  createSettlementTotals,
  createSettlementUnitOfWork,
  createSupportRepository,
  createTeamRepository,
  createCompanyRepository,
  createConfirmationStore,
  createAiTurnRepository,
  createConversationStore,
  createCustomerContactRepository,
  createCustomerRepository,
  createPartnerApplicationRepository,
  createPeerDirectory,
  createPaymentCredentials,
  createSubscriptionRepository,
  createCustomerChargeRepository,
  createPendingReplyStore,
  createWebhookInbox,
  createLegalConsentRepository,
  createPolicyNoticeViews,
  createCouponRepository,
  createPasswordResetTokens,
  createUserContacts,
  createFiscalCredentials,
  createInvoiceStore,
  createInvoiceXmlArchive,
  createSaleFiscalReader,
  createServiceInvoiceRepository,
  createPayableQueries,
  createManualReceivableUnitOfWork,
  createReceivableRepository,
  createPayableUnitOfWork,
  createProductRepository,
  createRetrievalStore,
  createReconciliationQueries,
  createReconciliationUnitOfWork,
  createConciliacaoComBaixaUnitOfWork,
  createSaleHistoryRepository,
  createSaleCancellationUnitOfWork,
  createSaleReturnUnitOfWork,
  createSaleUnitOfWork,
  createSupplierDirectory,
  createUsageEventDeletionLog,
  createUsageMeasurement,
  createUsageMeasurementSwitch,
  createUserDirectory,
  createWaitlistRepository,
  createWhatsappConsentRepository,
  getClient,
  lerChaveDeSegredo,
  type DatabaseHealth,
} from '@na-regua/db'
import { createFileStatementReader } from '@na-regua/banking'
import {
  createFakeInvoiceIssuer,
  criarBaixadorDeXmlFocus,
  criarEmissorFalsoComGuarda,
  criarCadastroDeEmpresasFocus,
  criarEmissorFocusNfe,
  criarEmissorNfsenFocus,
  criarGatilhosFocus,
} from '@na-regua/fiscal'
import { garantirGatilhoNfsen } from './gatilho-da-nfse.js'
import type { FocusWebhookDeps } from './routes/focus-webhook.js'
import {
  ambienteDaChave,
  ambienteDoAsaas,
  createFakeSubscriptionProvider,
  criarContaAsaas,
  criarProvedorDeAssinaturaAsaas,
} from '@na-regua/billing'
import { createFakePaymentGateway, criarGatewayAsaas } from '@na-regua/payments'
import type {
  GetInvoiceXmlDeps,
  InvoiceIssuer,
  PaymentGateway,
  ServiceInvoiceIssuer,
  SubscriptionProvider,
} from '@na-regua/core'
import type { CadastroDeps } from './routes/cadastro.js'
import type { ConnectionsRouteDeps } from './routes/connections.js'
import type { ConciliacaoDeps } from './routes/conciliacao.js'
import type { SaleRouteDeps } from './routes/sales.js'
import type { ContabilidadeDeps } from './routes/contabilidade.js'
import type { ConsultasDeps } from './routes/consultas.js'
import type { CustosFixosDeps } from './routes/custos-fixos.js'
import type { CustosVariaveisDeps } from './routes/custos-variaveis.js'
import type { ContasBancariasDeps } from './routes/contas-bancarias.js'
import type { WaitlistRouteDeps } from './routes/waitlist.js'
import type { WebhookRouteDeps } from './routes/webhooks.js'
import type { WhatsAppWebhookRouteDeps } from './routes/whatsapp-webhook.js'
import type { CadastroDeFornecedoresDeps } from './routes/cadastro-fornecedores.js'
import type { TaxasDeRecebimentoDeps } from './routes/taxas-de-recebimento.js'
import type { SituacaoDaAssinatura } from './plugins/session.js'
import type { BaixasDeps } from './routes/baixas.js'
import type { EstoqueDeps } from './routes/estoque.js'
import type { SuporteDeps } from './routes/suporte.js'
import type { AssinaturaDeps } from './routes/assinatura.js'
import { criarAvisoDeChamado } from './aviso-de-chamado.js'
import type { RelatoriosDeps } from './routes/relatorios.js'
import type { AuditoriaDeps } from './routes/auditoria.js'
import type { ContasDeps } from './routes/contas.js'
import type { CrmRouteDeps } from './routes/crm.js'
import { createInvoiceQueue } from './invoice-queue.js'
import { createConnectionNotifier } from './connection-notifier.js'
import { createBrasilApiCepLookup } from './cep-lookup.js'
import { createNominatimGeocoder } from './geocoder-nominatim.js'
import { createBrasilApiCnpjLookup } from './cnpj-lookup.js'
import { createBrasilApiNcmLookup } from './ncm-lookup.js'
import type { CredenciaisFiscaisDeps, EmissaoDeps } from './routes/fiscal.js'
import type { NfseDeps } from './routes/nfse.js'
import { createBrasilApiIbgeLookup } from './ibge-lookup.js'
import { createServiceInvoiceQueue } from './service-invoice-queue.js'
import { criarFilasDaPlataforma } from './filas-da-plataforma.js'
import { criarSinaisDasFilas, type SinaisDasFilas } from './sinais.js'
import { criarEnvioDeEmail, type EnvioDeEmail } from '@na-regua/email'
import { criarConsultaDoModelo, criarConsultaDoNumero } from './conferir-buddy.js'
import type { ConferenciaDeps } from './conferir-integracoes.js'
import type { EnsaioDeps } from './ensaio-da-mensalidade.js'
import { loadApiEnv, sentryEnvironment } from '@na-regua/env'
import type { ErrorReporter } from '@na-regua/observability'
import {
  createErrorReporter,
  createPerformanceMonitor,
  createTeamAlerts,
  tracedAll,
  withEmailDelivery,
  type ErrorReporting,
  type PerformanceMonitor,
  type PerformanceMonitorConfig,
  type TeamAlerts,
  type TeamAlertsConfig,
} from '@na-regua/observability/node'
import { Redis } from 'ioredis'
import { ANNOUNCED_POLICY_CHANGE, ErroDeIntegracao, motivoDoErro } from '@na-regua/contracts'
import { createUsageEvents, type UsageEvents, type UsageEventsConfig } from '@na-regua/usage-events'
import {
  createPostHogEventStore,
  posthogDeletionOffReason,
} from './usage-event-deletion/posthog-private-api.js'

/**
 * Validado aqui, na raiz de composicao, antes de qualquer I/O — NR-006. Se
 * faltar variavel obrigatoria o processo lanca e nao sobe; ver
 * packages/env/README.md.
 */
export const env = loadApiEnv()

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
    service: 'api',
    dsn: env.SENTRY_DSN,
    environment: sentryEnvironment(env),
    release: env.DEPLOY_TAG,
  })
}

/** Os alertas imediatos no Discord — NR-405. Sem webhook, nenhum. */
export function buildTeamAlerts(
  sentry: ErrorReporting,
  log: TeamAlertsConfig['log'],
  channel?: TeamAlertsConfig['channel'],
): TeamAlerts {
  return createTeamAlerts({
    service: 'api',
    environment: sentryEnvironment(env),
    release: env.DEPLOY_TAG,
    webhookUrl: env.DISCORD_ALERTS_WEBHOOK_URL,
    webUrl: env.WEB_URL,
    sentryOrgSlug: sentry.offReason === undefined ? env.SENTRY_ORG_SLUG : undefined,
    store: getRedis(),
    log,
    ...(channel === undefined ? {} : { channel }),
  })
}

/** O tempo de cada rota e de cada provedor, e o traco — NR-407. */
export function buildPerformanceMonitor(
  log: PerformanceMonitorConfig['log'],
): Promise<PerformanceMonitor> {
  return createPerformanceMonitor({
    service: 'api',
    dsn: env.SENTRY_DSN,
    environment: sentryEnvironment(env),
    release: env.DEPLOY_TAG,
    tracesSampleRate: env.SENTRY_TRACES_SAMPLE_RATE,
    store: getRedis(),
    log,
  })
}

/** O envio deste processo. Um so: as rotas e os casos de uso mandam para o mesmo. */
let usageEventSink: UsageEventSink = noopUsageEventSink

/**
 * O que os casos de uso recebem para contar o que fizeram — NR-413. Le o envio a
 * cada evento, para a ordem em que a api se monta nao importar.
 */
const usageRecorder = createUsageRecorder({
  usageEvents: {
    get isOn() {
      return usageEventSink.isOn
    },
    send: (event) => usageEventSink.send(event),
  },
  usageMeasurement: {
    isMeasured: (subject, at) =>
      createUsageMeasurement(getClient(env.DATABASE_URL)).isMeasured(subject, at),
  },
})

/** Os eventos de uso a caminho do PostHog — NR-412. Desligado por padrao. */
export async function buildUsageEvents(log: UsageEventsConfig['log']): Promise<UsageEvents> {
  const usageEvents = await createUsageEvents({
    isEnabled: env.USAGE_EVENTS_ENABLED,
    projectKey: env.POSTHOG_PROJECT_KEY,
    host: env.POSTHOG_HOST,
    environment: sentryEnvironment(env),
    log,
  })
  usageEventSink = usageEvents.sink
  return {
    ...usageEvents,
    /* A ultima venda antes do deploy ainda pode estar sendo conferida. */
    close: async (timeoutMs) => {
      await usageRecorder.settle(timeoutMs)
      await usageEvents.close(timeoutMs)
    },
  }
}

export function buildUsageEventsDeps({ sink }: UsageEvents): UsageEventsDeps {
  return {
    usageEvents: sink,
    usageMeasurement: createUsageMeasurement(getClient(env.DATABASE_URL)),
  }
}

/**
 * As contas encerradas e a exclusao dos eventos delas no PostHog — NR-416. Nao
 * depende de `USAGE_EVENTS_ENABLED`: desligar o envio nao apaga o que ja foi.
 */
export function buildClosedAccountsDeps(
  { outgoing }: UsageEvents,
  log: UsageEventsConfig['log'],
): UsageEventDeletionDeps {
  const sql = getClient(env.DATABASE_URL)
  const destination = {
    key: env.POSTHOG_DELETION_KEY,
    projectId: env.POSTHOG_PROJECT_ID,
    host: env.POSTHOG_HOST,
    environment: sentryEnvironment(env),
  }
  const offReason = posthogDeletionOffReason(destination)
  /* Sem a chave e o normal. Com ela, e mesmo assim desligada, alguem errou. */
  if (offReason !== undefined && destination.key !== undefined) {
    log('exclusao de eventos de uso desligada', { motivo: offReason })
  }
  return {
    platformAdmin: createPlatformAdminAccess(sql),
    usageEventDeletions: createUsageEventDeletionLog(sql),
    usageEventStore: createPostHogEventStore({ ...destination, outgoing, log }),
  }
}

export type RedisHealth = {
  ok: boolean
  latencyMs: number
  error?: string
}

let redis: Redis | undefined

export function getRedis(url = env.REDIS_URL): Redis {
  if (redis !== undefined) return redis

  const cliente = new Redis(url, {
    maxRetriesPerRequest: 1,
    lazyConnect: true,
    retryStrategy: () => null,
  })

  /*
   * Um ouvinte de `error`, e a api para de morrer quando o Redis nao esta de pe.
   *
   * `EventEmitter` do Node LANCA quando emite `error` sem ninguem ouvindo — e
   * ioredis emite `error` a cada falha de conexao. Sem esta linha, subir a api
   * com o Redis fora derrubava o processo com um `AggregateError ECONNREFUSED`
   * cru, sem passar por nenhum `try` do nosso codigo.
   *
   * Isso contradizia duas decisoes ja tomadas e escritas: o limitador declara
   * `skipOnError: true` ("limite degradado e melhor que api fora do ar por
   * causa do limitador"), e a checagem de isolamento deixa a api subir com o
   * BANCO fora, porque indisponibilidade de infra nao e falha de seguranca.
   * `skipOnError` cobre erro de COMANDO; o evento de conexao passava por baixo
   * dele.
   *
   * O sintoma para quem instalava era desproporcional a causa: a api nao subia,
   * o web nao criava conta nem entrava, e o erro falava de uma porta 6379 que
   * nada tem a ver com login.
   *
   * `warn` e nao `error`: `/health` ja responde 503 com o detalhe, e um erro
   * por tentativa de reconexao encheria o log sem acrescentar nada.
   */
  cliente.on('error', (erro: Error) => {
    console.warn(
      JSON.stringify({
        level: 40,
        msg: 'redis indisponivel — limite de requisicao cai para memoria; ver /health',
        motivo: motivoDoErro(erro),
      }),
    )
  })

  redis = cliente
  return redis
}

export async function checkRedis(): Promise<RedisHealth> {
  const startedAt = performance.now()
  try {
    const client = getRedis()
    if (client.status !== 'ready') await client.connect()
    await client.ping()
    return { ok: true, latencyMs: Math.round(performance.now() - startedAt) }
  } catch (error) {
    return {
      ok: false,
      latencyMs: Math.round(performance.now() - startedAt),
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

let sinaisDasFilas: ReturnType<typeof criarSinaisDasFilas> | undefined

/**
 * O worker e as filas, para o `/health` — RNF-061, NR-269. `null` quando nao deu
 * para ler: o `/health` nunca cai por causa de um sinal.
 */
export async function lerSinaisDasFilas(): Promise<SinaisDasFilas | null> {
  sinaisDasFilas ??= criarSinaisDasFilas(getRedis())
  return sinaisDasFilas.ler().catch(() => null)
}

let filasDaPlataforma: ReturnType<typeof criarFilasDaPlataforma> | undefined

/**
 * As filas para a Plataforma — RNF-062, NR-275. Abre na primeira consulta, e nao
 * na subida: sao onze filas para uma tela que quase nunca esta aberta.
 */
function montarFilasDaPlataforma(): PlatformQueues {
  const abrir = () => (filasDaPlataforma ??= criarFilasDaPlataforma(getRedis()))
  return {
    overview: () => abrir().overview(),
    retry: (fila, id) => abrir().retry(fila, id),
    discard: (fila, id) => abrir().discard(fila, id),
  }
}

export async function checkDatabase(): Promise<DatabaseHealth> {
  return checkConnection(env.DATABASE_URL)
}

export type IsolationCheck =
  | { readonly status: 'enforced'; readonly role: string }
  /** Nao deu para verificar: banco fora do ar na subida. */
  | { readonly status: 'unknown'; readonly reason: string }
  | { readonly status: 'bypassed'; readonly reason: string }

/**
 * Verifica, na subida, que a conexao da aplicacao esta sujeita a RLS.
 *
 * A CI encontrou isto do jeito caro: em um ambiente real o isolamento entre
 * empresas nao estava em vigor, porque a aplicacao conectava com um papel
 * superusuario — e superusuario ignora politica de RLS inteiramente, `FORCE
 * ROW LEVEL SECURITY` incluido. Nada dava erro; toda consulta simplesmente
 * devolvia as linhas de todas as lojas.
 *
 * A distincao entre os tres desfechos e o ponto:
 *
 * - **`bypassed`** e configuracao errada e vaza dado entre lojas. Derruba o
 *   processo. Melhor nao subir que subir sem isolamento.
 * - **`unknown`** e banco fora do ar na subida, que e indisponibilidade e nao
 *   falha de seguranca. A api sobe: `/health` ja responde 503, o orquestrador
 *   ja sabe, e recusar subir aqui deixaria nem o `/health/live` de pe.
 * - **`enforced`** e o caso normal.
 */
export async function checkIsolation(): Promise<IsolationCheck> {
  try {
    const status = await assertRlsEnforced(getClient(env.DATABASE_URL))
    return { status: 'enforced', role: status.role }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)

    /* A mensagem do `assertRlsEnforced` e a unica que significa "configurado
       errado". Qualquer outra falha e do caminho ate o banco. */
    return reason.includes('IGNORA as politicas de RLS')
      ? { status: 'bypassed', reason }
      : { status: 'unknown', reason }
  }
}

export async function shutdown(): Promise<void> {
  await Promise.allSettled([closeConnection(), redis?.quit()])
  redis = undefined
}

/**
 * Dependencias do fechamento de venda — NR-027.
 *
 * `unitOfWork` e de `db` e abre a transacao com o tenant definido. Em
 * `settings`, a tabela de tarifas e a que a loja gravou (DEC-027, NR-223);
 * aliquota e teto de desconto ainda sao o padrao de `core`, porque **nao tem
 * tabela** (ver `CompanySettingsRepository`). Quando tiverem, so esta funcao
 * muda.
 *
 * Funcao e nao constante: `getClient()` abre conexao, e abrir conexao no topo
 * do modulo faria importar a composicao — inclusive num teste — conectar no
 * banco.
 */
export function buildSaleDeps(): SaleRouteDeps {
  const sql = getClient(env.DATABASE_URL)
  return {
    unitOfWork: createSaleUnitOfWork(sql),
    /* Cancelamento tem escopo transacional proprio — ver
       ports/sale-cancellation.ts, em core. */
    uow: createSaleCancellationUnitOfWork(sql, env.FISCAL_AMBIENTE),
    /* Devolucao parcial — RF-044. Mesma transacao por empresa, porta propria. */
    returns: createSaleReturnUnitOfWork(sql, env.FISCAL_AMBIENTE),
    /* Taxas de recebimento da loja (DEC-027, NR-223): a tabela gravada pela
       loja; sem ela, a padrao de `core` — a mesma de antes. */
    settings: comTaxasDaLoja(createDefaultSaleSettings(), createPaymentFeeSettingsRepository(sql)),
    /* O fuso vem da `TZ` pelo mesmo motivo dos relatorios: "vendas de 15 de
       marco" e uma pergunta com fuso embutido, e a venda das 21h30 em Sao
       Paulo e 16 de marco em UTC. */
    history: createSaleHistoryRepository(sql, env.TZ, env.FISCAL_AMBIENTE),
    usage: usageRecorder,
    pendingInvoices: buildPendingInvoiceDeps(sql),
  }
}

/**
 * Como o estorno descobre o que houve com a nota ja enviada — TRI-038.
 *
 * Sem `SECRETS_KEY` nao ha como perguntar, e os emissores de consulta daqui
 * responderiam "nao conheco": para o estorno isso e a PROVA de que nada saiu. Sem
 * chave a resposta e "nao sei", e o estorno espera.
 */
function buildPendingInvoiceDeps(sql: ReturnType<typeof getClient>): PendingInvoiceDeps {
  const requests = createInvoiceStore(sql, env.FISCAL_AMBIENTE)
  const canAsk = env.FISCAL_PROVIDER === 'fake' || env.SECRETS_KEY !== undefined
  const cannotAsk = {
    consult: async () => {
      throw new ErroDeIntegracao('API sem SECRETS_KEY: não dá para consultar a nota.', {
        provedor: 'focusnfe',
        operacao: 'consultar nota',
      })
    },
  }
  return {
    nfce: { requests, issuer: canAsk ? montarEmissorDaApi(sql, requests) : cannotAsk },
    nfse: {
      requests: createServiceInvoiceRepository(sql, env.FISCAL_AMBIENTE),
      issuer: canAsk ? montarEmissorNfsenDaApi(sql) : cannotAsk,
    },
    usage: usageRecorder,
  }
}

/**
 * Dependencias de sessao — NR-014, ADR-0002.
 *
 * A sessao e a desaceleracao vivem no Postgres desde a NR-083. O provedor de
 * identidade e escolhido por `AUTH_PROVIDER` — ver `criarIdentidade`.
 */
export function buildAuthDeps(): AuthRouteDeps {
  const sql = getClient(env.DATABASE_URL)
  const inicioDoTeste = montarTesteDoCadastro()

  /*
   * A MESMA instancia serve de `provider` e de `registrar`.
   *
   * Duas instancias seriam dois armazenamentos: o cadastro escreveria num e o
   * login leria do outro — e a pessoa cadastrava e nao entrava. E exatamente o
   * defeito que este trecho existe para nao repetir.
   */
  const identidade = criarIdentidade()

  return {
    provider: identidade,
    registrar: identidade,
    companies: createCompanyRepository(sql),
    accounts: createChartOfAccountsRepository(sql, env.TZ, env.FISCAL_AMBIENTE),
    users: createUserDirectory(sql),
    /*
     * Sessao e desaceleracao no POSTGRES — NR-083.
     *
     * Eram `Map` na instancia, e as tres consequencias estao na migration 0022:
     * reiniciar deslogava todo mundo, duas instancias nao compartilhavam nada,
     * e sessao nao dava para revogar — que era o que impedia a RF-006 e fazia
     * "Sair" nao encerrar nada.
     */
    sessions: createSessionIssuer(sql),
    throttle: createLoginThrottle(sql),
    /*
     * A trilha do login ainda nao persiste: `packages/db` nao expoe repositorio
     * de auditoria. Registrar em memoria e melhor que nao registrar — o caso de
     * uso continua exercitando o caminho, e o dia em que o repositorio existir
     * so muda esta linha. Mas nao e trilha de verdade, e por isso entra na
     * mesma guarda de producao.
     */
    audit: createAuditTrail(sql),
    /* Super Admin — ADR-0007. Mesma conexao das outras portas de identidade. */
    platformAdmin: createPlatformAdminAccess(sql),
    /* Chamados vistos pela plataforma — NR-215. */
    supportInbox: createSupportInboxRepository(sql),
    storage: buildArquivosEmDisco(),
    /* A trilha de todas as lojas, so para Super Admin — NR-251, DEC-033. */
    platformAudit: createPlatformAuditQueries(sql),
    /* Metricas do produto e funil por loja — NR-410. */
    platformMetrics: createPlatformMetrics(sql),
    /* O pedido da loja para nao ser medida — NR-412. */
    usageMeasurementSwitch: createUsageMeasurementSwitch(sql),
    metricsSettings: {
      timeZone: env.TZ,
      brlMicrosPerUsd:
        env.USD_BRL_RATE === undefined ? undefined : Math.round(env.USD_BRL_RATE * 1_000_000),
    },
    /* O que falhou nas filas do worker — RNF-062, NR-275. */
    queues: montarFilasDaPlataforma(),
    /*
     * Candidatura de Parceiro — NR-115, ADR-0013.
     *
     * Mesmo objeto serve `signup()` (so chamada se `account.type === 'parceiro'`)
     * E `registerPartnersRoutes` (`/admin/parceiros*`, `/parceiros/*`) — `authDeps`
     * ja tem `partners`+`platformAdmin`, mesmo raciocinio de `registerAdminRoutes(app, authDeps)`
     * logo abaixo: nao abre uma segunda conexao so para repetir os mesmos dois campos.
     */
    partners: createPartnerApplicationRepository(sql),
    ...comAvisoDeParceiro(),
    /* Confirmacao e decisao por e-mail a quem se candidata — achado do QA. */
    applicantNotice: montarAvisosAoCandidato(),
    /* Envio de teste do Super Admin, com o motivo da falha — achado do QA. */
    emailTester: montarEnvioDeEmail(),

    /*
     * Prova de aceite dos documentos legais — RF-02/RF-03, migration 0015.
     *
     * Vem no mesmo objeto pelo mesmo motivo de `partners`: serve `signup()`
     * (que grava o aceite do cadastro) e `buildLegalDeps` (`/legal/*`,
     * que cuida do reaceite quando sai versao nova).
     */
    legalConsents: createLegalConsentRepository(sql),

    /* Cupom de indicacao — RF-114. `signup()` grava o vinculo, e
       `GET /cupons/:codigo` confere o codigo enquanto a pessoa digita. */
    coupons: createCouponRepository(sql),

    /* Periodo de teste da loja que nasce no cadastro — RF-110, NR-063. Sem os
       prazos configurados, o cadastro segue sem assinatura, como antes. */
    ...(inicioDoTeste === undefined ? {} : { assinatura: inicioDoTeste }),

    /*
     * Recuperar senha — NR-014. O link no banco, a senha no provedor de
     * identidade (a mesma instancia do login), e o e-mail no log ate o
     * provedor de e-mail ser escolhido.
     */
    resetTokens: createPasswordResetTokens(sql),
    passwords: identidade,
    email: montarEnvioDeEmail(),
    webUrl: env.WEB_URL,

    /* Trocar o celular — RF-132: o contato no banco e o mesmo provedor do login. */
    contacts: createUserContacts(sql),
    phoneChanger: identidade,
    /* Meu perfil — NR-153: e-mail e senha no mesmo provedor do login. */
    editor: identidade,
    usage: usageRecorder,
  }
}

/** `/legal/*`: o reaceite (RF-03) e o aviso de que a politica vai mudar (NR-415). */
export function buildLegalDeps({ legalConsents, users }: AuthRouteDeps): LegalRouteDeps {
  return {
    legalConsents,
    users,
    policyNoticeViews: createPolicyNoticeViews(getClient(env.DATABASE_URL)),
    announcedPolicyChange: ANNOUNCED_POLICY_CHANGE,
  }
}

/**
 * Minimo de senha, o mesmo que `signupInputSchema` promete na tela.
 *
 * Repetido aqui porque quem recusa e o provedor, e um numero diferente daria a
 * pior das recusas: o formulario aceita, a chamada sai, e o erro volta do outro
 * lado com o texto dele.
 */
const MINIMO_DE_SENHA = 8

/**
 * Quem prova a identidade — ADR-0002.
 *
 * A ADR separou a decisao em duas perguntas, e esta funcao e o resultado da
 * segunda. As duas implementacoes satisfazem as MESMAS portas
 * (`IdentityProvider` e `IdentityRegistrar`), entao trocar de provedor e trocar
 * este `if` — e nao migrar modelo de acesso, que continua sendo nosso. Era essa
 * a aposta da ADR quando ela deixou a escolha entre a opcao C e a D em aberto,
 * e ela se pagou: o Better Auth entrou sem tocar em `core`, em `db`, nem em
 * nenhuma tela.
 *
 * `fake` segue sendo o modo local, e `assertAuthUsavelEmProducao` recusa subir
 * com ele em producao.
 */
export function criarIdentidade(): IdentityProvider &
  IdentityRegistrar &
  PasswordSetter &
  IdentityPhoneChanger &
  IdentityAccountEditor {
  if (env.AUTH_PROVIDER === 'better-auth') {
    if (env.BETTER_AUTH_SECRET === undefined) {
      /*
       * Falha no BOOT, e nao no primeiro login.
       *
       * Sem o segredo a biblioteca gera um por processo: duas instancias
       * assinariam diferente, e cada reinicio invalidaria o que a anterior
       * emitiu. E o mesmo defeito que a NR-083 acabou de tirar da nossa sessao,
       * e ele voltaria pela porta do provedor.
       */
      throw new Error(
        'AUTH_PROVIDER=better-auth exige BETTER_AUTH_SECRET (ADR-0002, opcao D). ' +
          'Gere 32+ caracteres aleatorios e defina em .env.',
      )
    }

    return new IdentidadeBetterAuth({
      databaseUrl: env.DATABASE_URL,
      secret: env.BETTER_AUTH_SECRET,
      minimoDeSenha: MINIMO_DE_SENHA,
    })
  }

  /*
   * O falso persiste em DISCO, e nao em memoria. `pnpm dev` roda com `tsx
   * watch`: com o mapa em memoria, CADA ARQUIVO SALVO apagava todas as contas,
   * e a pessoa ficava presa — o login recusava porque a credencial evaporou, e
   * cadastrar de novo recusava porque a empresa continuava no Postgres.
   */
  return new IdentidadeEmArquivo()
}

/**
 * Recusa subir em producao com a autenticacao de desenvolvimento.
 *
 * Mesmo mecanismo do `checkIsolation`: ambiente mal configurado tem de derrubar
 * o processo, nao aceitar login em silencio. `AUTH_PROVIDER=fake` aceita
 * qualquer credencial — subir assim seria publicar um sistema sem porta.
 *
 * A mensagem ENCURTOU nesta tarefa, e o encurtamento e a noticia: ela dizia que
 * "a sessao e a desaceleracao tambem sao de memoria", e as duas passaram a
 * viver no Postgres (NR-083). Sobrou uma coisa a resolver, e e a escolha entre
 * a Opcao C e a D da ADR-0002 — provedor gerenciado ou biblioteca
 * auto-hospedada.
 */
export function assertAuthUsavelEmProducao(): void {
  if (env.NODE_ENV === 'production' && env.AUTH_PROVIDER === 'fake') {
    throw new Error(
      'AUTH_PROVIDER=fake aceita qualquer credencial e nao pode rodar em producao. ' +
        'A sessao e a desaceleracao ja sao persistentes; falta o provedor de ' +
        'identidade (ADR-0002, opcao C ou D). Defina um provedor real antes de subir.',
    )
  }
}

/**
 * Por que os links dos e-mails nao abririam — NR-253.
 *
 * `WEB_URL` tem `http://localhost:3000` como padrao, que e o certo na maquina
 * de quem desenvolve. Em producao, o `.env.production` da VPS nao tinha a
 * linha, e o e-mail de nova senha de 01/12 chegou com o link para
 * `localhost` — que no celular de quem clica nao e lugar nenhum. O mesmo valia
 * para o convite e o aviso de candidatura de Parceiro.
 *
 * Aviso, e nao recusa de boot: o criterio de `motivoDoAgenteIndisponivel`.
 * Link quebrado nao vaza nada de ninguem; derrubar a api por ele tiraria venda
 * e caixa do ar junto. O aviso vai para o log de subida, que o workflow
 * "Diagnostico — VPS" mostra.
 */
export function avisoDoEnderecoDaWeb(): string | undefined {
  if (env.NODE_ENV !== 'production') return undefined

  const host = new URL(env.WEB_URL).hostname
  if (host !== 'localhost' && host !== '127.0.0.1' && host !== '[::1]') return undefined

  return (
    `WEB_URL aponta para ${env.WEB_URL} em producao: os links dos e-mails ` +
    '(nova senha, convite, aviso de Parceiro) nao abrem para quem recebe. ' +
    'Defina WEB_URL com o endereco publico da web (o deploy grava a de producao).'
  )
}

/**
 * Dependencias de cadastro — NR-026.
 *
 * Os tres repositorios sao reais. `companies` e o unico que precisa de
 * tratamento especial na escrita — a politica raiz exige que a empresa nasca
 * sob o proprio tenant, e o repositorio cuida disso.
 */
export function buildCadastroDeps(): CadastroDeps {
  const sql = getClient(env.DATABASE_URL)
  return {
    companies: createCompanyRepository(sql),
    customers: createCustomerRepository(sql),
    /* Inadimplentes — RF-071. "Hoje" no fuso da loja, como os relatorios. */
    delinquency: createDelinquencyQueries(sql, env.TZ),
    /* O diario de contatos da ficha — RF-011, NR-072. Porta propria: a de
       clientes responde "quem e este", esta responde "o que ja falamos". */
    contacts: createCustomerContactRepository(sql),
    /* Consentimento de WhatsApp — RF-016. Le e escreve as duas colunas de
       `customers` que existiam desde a 0002 sem ninguem tocar nelas. */
    consents: createWhatsappConsentRepository(sql),
    products: createProductRepository(sql),
    /* Desambiguacao em portugues de balcao — RF-102, ADR-0017. Indexa no
       cadastro e serve de plano B quando a busca exata nao acha. */
    retrieval: createRetrievalStore(sql),
    /* NCM que nao existe na tabela oficial e recusado no cadastro. */
    ncmLookup: createBrasilApiNcmLookup(),
    /* O onboarding semeia o plano de contas padrao — RF-081, NR-077. */
    accounts: createChartOfAccountsRepository(sql, env.TZ, env.FISCAL_AMBIENTE),
    /*
     * A importacao de planilha grava o saldo inicial, e saldo so muda por
     * MOVIMENTO (RF-124). Por isso o cadastro precisa do estoque: sem ele, o
     * lojista informaria 40 unidades na planilha e o produto nasceria zerado —
     * que era exatamente o que acontecia antes.
     */
    uow: createInventoryUnitOfWork(sql),
    audit: createAuditTrail(sql),
    /* Geocodifica o endereco ao salvar — ADR-0008. A mesma porta atende
       `GET /enderecos/cep/:cep`, em `buildConsultasDeps`. */
    cepLookup: createBrasilApiCepLookup(),
    /* A posicao pela rua e numero; o CEP vira so o reserva (achado do QA:
       lojas vizinhas apareciam a 0 km). */
    geocoder: createNominatimGeocoder(),
    /* Periodo de teste junto com a empresa — RF-110. `undefined` sem os
       prazos configurados, e o cadastro segue funcionando. A mesma regra do
       cadastro de conta: so quando a mensalidade pode ser paga — NR-262. */
    assinatura: montarTesteDoCadastro(),
    usage: usageRecorder,
  }
}

/**
 * Aviso de nova candidatura de Parceiro — NR-114.
 *
 * Sem `AVISO_PARCEIRO_EMAIL`, nao ha aviso: a fila do painel do Super Admin
 * continua sendo a fonte. Com ele, sai pelo mesmo envio de e-mail da troca de
 * senha (SMTP ou log), sem segundo provedor para configurar.
 */
function montarAvisoDeParceiro(): PartnerApplicationAlert | undefined {
  const destino = env.AVISO_PARCEIRO_EMAIL
  if (destino === undefined) return undefined
  const email = montarEnvioDeEmail()

  return {
    candidaturaRecebida: (c) =>
      email.send({
        to: destino,
        subject: `Nova candidatura de Parceiro: ${c.companyName}`,
        text: [
          `${c.companyName} se candidatou a Parceiro.`,
          `E-mail: ${c.email}`,
          `Cupom pretendido: ${c.couponCode ?? 'sugerido pelo sistema'}`,
          '',
          c.message,
          '',
          `Aprovar ou recusar: ${env.WEB_URL}/app/plataforma/parceiros`,
        ].join('\n'),
      }),
  }
}

/** `partnerAlert` so quando ha destino — campo opcional nao recebe `undefined`. */
function comAvisoDeParceiro(): { partnerAlert?: PartnerApplicationAlert } {
  const aviso = montarAvisoDeParceiro()
  return aviso === undefined ? {} : { partnerAlert: aviso }
}

/*
 * Um envio so para o processo inteiro: cada chamada antiga abria um transporte
 * SMTP proprio. O modo (`smtp` | `log`) sai daqui para o `/health` e para o
 * teste do Super Admin — achado do QA: ninguem via que o servidor estava sem
 * SMTP, e os e-mails so iam para o log.
 */
let envioDeEmail: EnvioDeEmail | undefined

export function modoDoEmail(): 'smtp' | 'log' {
  return montarEnvioDeEmail().mode
}

/** O envio de verdade e um provedor externo; o de log nao sai daqui — NR-407. */
function medirEnvio(envio: EnvioDeEmail): EnvioDeEmail {
  if (envio.mode === 'log') return envio
  return {
    ...envio,
    send: (mensagem) => withEmailDelivery(() => envio.send(mensagem)),
    enviarOuFalhar: (mensagem) => withEmailDelivery(() => envio.enviarOuFalhar(mensagem)),
  }
}

function montarEnvioDeEmail(): EnvioDeEmail {
  if (envioDeEmail !== undefined) return envioDeEmail
  const envio = criarEnvioDeEmail(env)
  envioDeEmail = medirEnvio(providerFaults?.email(envio) ?? envio)
  return envioDeEmail
}

/**
 * Os e-mails a quem se candidata a Parceiro — achado do QA. Antes so quem
 * aprova recebia aviso; quem se candidatava nao sabia de nada, nem da decisao.
 */
function montarAvisosAoCandidato(): PartnerApplicantNotice {
  const email = montarEnvioDeEmail()
  const entrar = `${env.WEB_URL}/login`
  const assinatura = ['', 'Equipe EiBuddy']
  return {
    recebida: (c) =>
      email.send({
        to: c.email,
        subject: 'Recebemos sua candidatura de Parceiro EiBuddy',
        text: [
          'Olá!',
          '',
          `Recebemos a candidatura de ${c.companyName} para ser Parceiro EiBuddy.`,
          c.couponCode === null ? '' : `Cupom pedido: ${c.couponCode}.`,
          'Vamos analisar e avisamos por e-mail assim que houver uma resposta.',
          'Enquanto isso, sua conta já funciona normalmente.',
          '',
          `Entrar: ${entrar}`,
          ...assinatura,
        ].join('\n'),
      }),
    aprovada: (c) =>
      email.send({
        to: c.email,
        subject: 'Sua conta de Parceiro EiBuddy foi aprovada',
        text: [
          'Boa notícia!',
          '',
          `A candidatura de ${c.companyName} para Parceiro EiBuddy foi aprovada.`,
          c.couponCode === null
            ? 'Seu cupom de indicação já está ativo.'
            : `Seu cupom de indicação ${c.couponCode} já está ativo: quem usar ganha o desconto e a indicação fica no seu nome.`,
          '',
          `Entrar: ${entrar}`,
          ...assinatura,
        ].join('\n'),
      }),
    recusada: (c) =>
      email.send({
        to: c.email,
        subject: 'Sua candidatura de Parceiro EiBuddy não foi aprovada',
        text: [
          'Olá!',
          '',
          `A candidatura de ${c.companyName} para Parceiro EiBuddy não foi aprovada desta vez.`,
          c.note === null ? '' : `Motivo: ${c.note}`,
          'Você pode corrigir os dados e reenviar a candidatura pela sua conta.',
          '',
          `Entrar: ${entrar}`,
          ...assinatura,
        ].join('\n'),
      }),
  }
}

/**
 * As dependencias do periodo de teste — RF-110, NR-063.
 *
 * `undefined` quando os prazos nao estao configurados, e e o caso padrao
 * hoje: eles sao a QST-002, ainda aberta. Enquanto for assim, a empresa nasce
 * sem assinatura — o estado que `getSubscription` trata como "pode lancar".
 *
 * Os quatro andam juntos de proposito. Meio periodo de teste configurado seria
 * um teste que comeca e nunca avisa que vai acabar, ou uma tolerancia sem
 * teste que a preceda — e um `?? 7` aqui escolheria por produto, escondido
 * numa raiz de composicao.
 */
export function montarInicioDoTeste() {
  const { BILLING_TRIAL_DAYS, BILLING_TRIAL_WARNING_DAYS, BILLING_GRACE_DAYS, BILLING_TRIAL_PLAN } =
    env

  if (
    BILLING_TRIAL_DAYS === undefined ||
    BILLING_TRIAL_WARNING_DAYS === undefined ||
    BILLING_GRACE_DAYS === undefined ||
    BILLING_TRIAL_PLAN === undefined
  ) {
    return undefined
  }

  return {
    subscriptions: createSubscriptionRepository(getClient(env.DATABASE_URL)),
    politica: {
      diasDeTeste: BILLING_TRIAL_DAYS,
      diasDeAvisoDoFimDoTeste: BILLING_TRIAL_WARNING_DAYS,
      diasDeTolerancia: BILLING_GRACE_DAYS,
      diasDeAvisoDoBloqueio: env.BILLING_BLOCK_WARNING_DAYS ?? 0,
    },
    planoDoTeste: BILLING_TRIAL_PLAN,
  }
}

/**
 * Conexao entre lojistas por proximidade — NR-107, ADR-0008.
 *
 * `notifier` usa a MESMA conexao Redis da fila de emissao — ver o comentario
 * em `buildEmissaoDeps`.
 */
export function buildConnectionsDeps(): ConnectionsRouteDeps {
  const sql = getClient(env.DATABASE_URL)
  return {
    suppliers: createSupplierDirectory(sql),
    connections: createConnectionRequests(sql),
    notifier: createConnectionNotifier(getRedis()),
    companies: createCompanyRepository(sql),
  }
}

/**
 * Dependencias da agenda — NR-036.
 *
 * O repositorio e real (Postgres, com o tenant definido pela transacao) e o
 * agendador de lembrete e uma fila BullMQ com atraso.
 *
 * **O lembrete e agendado, mas ainda nao e ENTREGUE.** Nenhum consumidor le a
 * fila `appointment-remind` — o registro de consumidores do worker (NR-041)
 * cobre emissao, mensagem e cobranca, e nao esta. Entao o job fica la, pronto
 * na hora certa, esperando quem o processe. Isso esta dito no PR: agendar sem
 * consumir e melhor que nao agendar (o dado existe quando o consumidor chegar),
 * mas nao e RF-091 fechada.
 */
export function buildAgendaDeps(): AgendaDeps {
  const sql = getClient(env.DATABASE_URL)
  return {
    appointments: createAppointmentRepository(sql),
    reminders: createReminderScheduler(getRedis()),
    /* Marcar e cancelar entram na trilha — RF-123. */
    audit: createAuditTrail(sql),
  }
}

/**
 * Dependencias de contas a pagar — NR-074.
 *
 * `ids` e `uow` sao o mesmo objeto porque a implementacao em `db` nao gera id
 * de recorrencia — ela usa o do `randomUUID` do Node, injetado aqui. Manter o
 * gerador como porta e o que deixa o teste saber o que vai sair.
 */
/**
 * Extrato e conciliacao — NR-076.
 *
 * Uma instancia de leitura sob dois nomes: `queries` e a porta que o caso de
 * uso de sugestao declara, `listQueries` a que o da fila declara, e as duas sao
 * leitura do mesmo repositorio. Criar duas seria abrir duas vezes o que a
 * conexao ja compartilha.
 *
 * A trilha e a MESMA nos dois ramos de proposito: importar e conciliar contam
 * a historia de um extrato so, e duas trilhas separadas obrigariam quem audita
 * a juntar as pontas.
 */
export function buildConciliacaoDeps(): ConciliacaoDeps {
  const sql = getClient(env.DATABASE_URL)
  const queries = createReconciliationQueries(sql)
  /*
   * A trilha no POSTGRES — NR-087.
   *
   * Era `InMemoryAuditTrail` aqui e em seis outros builders: toda venda, baixa,
   * convite, anonimizacao e exportacao era registrada num `Map` que morria com
   * o processo. "Quem baixou a base inteira, e quando" — a pergunta de depois
   * de um vazamento — nao tinha resposta.
   *
   * Esta e a trilha de FORA da transacao. A conciliacao em si audita por
   * dentro, com `tx.record`, e por isso `ConciliacaoDeps` deixou de pedir uma:
   * quem sobrou aqui e a IMPORTACAO de extrato, que registra um arquivo ja
   * lido.
   */
  const audit = createAuditTrail(sql)
  const transactions = createBankTransactionWriter(sql)

  return {
    uow: createReconciliationUnitOfWork(sql),
    /* Conciliar da baixa — DEC-026: conciliacao e baixa na mesma transacao, e
       a conta da baixa conferida contra as contas da loja. */
    baixas: createConciliacaoComBaixaUnitOfWork(sql),
    bankAccounts: createBankAccountRepository(sql),
    queries,
    listQueries: queries,
    import: {
      parser: createFileStatementReader(),
      transactions: providerFaults?.bankStatements(transactions) ?? transactions,
      audit,
      ids: { next: () => randomUUID() },
    },
  }
}

/**
 * Faturamento e rankings — NR-077, US-041.
 *
 * O fuso vem da `TZ` do ambiente e nao de uma constante no repositorio: e ele
 * que decide em qual MES cai a venda das 21h30 do dia 31, e essa decisao tem
 * de ter uma fonte so no sistema inteiro.
 */
export function buildRelatoriosDeps(): RelatoriosDeps {
  const sql = getClient(env.DATABASE_URL)
  return { reports: createReportRepository(sql, env.TZ, env.FISCAL_AMBIENTE) }
}

/** Leitura da trilha de auditoria — US-061. Sob RLS, pela conexao comum. */
export function buildAuditoriaDeps(): AuditoriaDeps {
  const sql = getClient(env.DATABASE_URL)
  return { auditQueries: createAuditQueries(sql) }
}

/**
 * Saldo, ajuste e trilha de estoque — NR-023.
 *
 * A trilha e obrigatoria e nao opcional: a RF-123 pede autoria do ajuste, e uma
 * dependencia opcional aqui seria justamente a que some quando quem monta o
 * grafo esquece dela. Enquanto `db` nao expuser repositorio de auditoria, ela e
 * de memoria — mesma pendencia das outras, e a mesma guarda de producao.
 */
export function buildEstoqueDeps(): EstoqueDeps {
  const sql = getClient(env.DATABASE_URL)
  return {
    products: createInventoryQueries(sql).products,
    uow: createInventoryUnitOfWork(sql),
    historico: createInventoryHistory(sql),
    restock: createRestockQueries(sql),
  }
}

/**
 * Chamados de suporte — NR-080.
 *
 * `quemEscreve` le o nome de quem esta logado para a conversa dizer quem falou.
 * O nome e COPIADO na mensagem, e nao referenciado: quem escreveu pode sair da
 * empresa, e a conversa tem de continuar legivel.
 */
/**
 * A situacao da assinatura — NR-216.
 *
 * O repositorio e montado SEMPRE, e nao so quando `montarInicioDoTeste()`
 * existe: sem os prazos (QST-002) nenhuma assinatura nasce, mas a leitura
 * precisa responder "sem assinatura, pode lancar" — e uma assinatura gravada
 * por fora (suporte, migracao) tem de aparecer do mesmo jeito.
 */
export function buildAssinaturaDeps(): AssinaturaDeps {
  const sql = getClient(env.DATABASE_URL)
  const subscriptions = createSubscriptionRepository(sql)
  const cobranca = montarCobrancaDaAssinatura()
  return cobranca === undefined
    ? { subscriptions }
    : {
        subscriptions,
        /* Com os prazos, a situacao traz o aviso que vale hoje — RF-111. */
        politica: cobranca.politica,
        cobranca: {
          subscriptions,
          provider: cobranca.provider,
          companies: createCompanyRepository(sql),
          coupons: createCouponRepository(sql),
          politica: cobranca.politica,
        },
      }
}

/**
 * O periodo de teste que o CADASTRO abre — NR-063.
 *
 * So quando a mensalidade PODE ser paga: prazos configurados sem o Asaas em
 * producao dariam um teste que termina em acesso restrito sem fatura nenhuma
 * para pagar. Sem cobranca, a loja nasce sem assinatura ("liberado").
 */
export function montarTesteDoCadastro() {
  return montarCobrancaDaAssinatura() === undefined ? undefined : montarInicioDoTeste()
}

/**
 * Quem cobra a mensalidade — NR-063.
 *
 * - Com a chave da conta-pai (`ASAAS_API_KEY`): o Asaas, no ambiente de
 *   `ASAAS_AMBIENTE`.
 * - Sem a chave e FORA de producao: o provedor falso, em memoria, para a tela
 *   de planos e o Pix serem testaveis no desenvolvimento e na CI.
 * - Sem a chave EM producao: ninguem. "Assinar" responde 503 com o motivo, e
 *   nenhuma loja e cobrada por um provedor de mentira.
 *
 * Os prazos (QST-002) sao condicao para as tres: sem eles a maquina de
 * estados nao sabe o que fazer com a fatura que vence.
 */
let provedorFalsoDaAssinatura: SubscriptionProvider | undefined
function montarCobrancaDaAssinatura() {
  const inicio = montarInicioDoTeste()
  if (inicio === undefined) return undefined
  if (env.ASAAS_API_KEY !== undefined) {
    return {
      politica: inicio.politica,
      provider: criarProvedorDeAssinaturaAsaas({
        ambiente: ambienteDoAsaas(env),
        apiKey: env.ASAAS_API_KEY,
        ...(env.ASAAS_WEBHOOK_AUTH_TOKEN === undefined
          ? {}
          : { webhookAuthToken: env.ASAAS_WEBHOOK_AUTH_TOKEN }),
      }),
    }
  }
  if (env.NODE_ENV === 'production') return undefined
  /* Um por processo: o falso guarda as faturas em memoria, e criar um por
     pedido esqueceria a assinatura entre "Assinar" e "Pagar". */
  if (provedorFalsoDaAssinatura === undefined) {
    const falso = createFakeSubscriptionProvider()
    provedorFalsoDaAssinatura = providerFaults?.billing(falso) ?? falso
  }
  return { politica: inicio.politica, provider: provedorFalsoDaAssinatura }
}

/** A mesma exigencia de `buildWhatsAppWebhookDeps`: com um a menos, nada funciona. */
function consultaDoWhatsapp(): ConferenciaDeps['whatsapp'] {
  if (env.WHATSAPP_PROVIDER !== 'meta') {
    return { falta: 'ligar o numero da Meta (docs/arquitetura/integracoes/meta-cloud-api.md)' }
  }
  const { WHATSAPP_API_TOKEN: apiToken, WHATSAPP_PHONE_NUMBER_ID: phoneNumberId } = env
  const faltam = [
    apiToken === undefined && 'WHATSAPP_API_TOKEN',
    phoneNumberId === undefined && 'WHATSAPP_PHONE_NUMBER_ID',
    env.WHATSAPP_WEBHOOK_SECRET === undefined && 'WHATSAPP_WEBHOOK_SECRET',
    env.WHATSAPP_VERIFY_TOKEN === undefined && 'WHATSAPP_VERIFY_TOKEN',
  ].filter((v) => v !== false)
  if (apiToken === undefined || phoneNumberId === undefined || faltam.length > 0) {
    return { falta: faltam.join(', ') }
  }
  return criarConsultaDoNumero({ apiToken, phoneNumberId, baseUrl: env.WHATSAPP_API_BASE_URL })
}

/**
 * O que o deploy confere depois de subir — NR-263: e-mail e mensalidade.
 *
 * O endereco do webhook e o PUBLICO da api (`ASAAS_WEBHOOK_BASE_URL`), e nao o
 * `API_URL`, que em producao aponta para a rede interna do compose — NR-266. Sem
 * https (desenvolvimento) nao ha webhook a cadastrar: o Asaas nao alcancaria.
 */
export function buildConferenciaDeps(): ConferenciaDeps {
  const inicio = montarInicioDoTeste()
  const base = {
    producao: env.NODE_ENV === 'production',
    email: montarEnvioDeEmail(),
    assistente:
      env.OPENAI_API_KEY === undefined
        ? null
        : criarConsultaDoModelo({ apiKey: env.OPENAI_API_KEY, modelo: env.AGENT_MODEL }),
    whatsapp: consultaDoWhatsapp(),
  }
  if (env.ASAAS_API_KEY === undefined || inicio === undefined) {
    return {
      ...base,
      mensalidade: {
        ligada: false,
        falta:
          env.ASAAS_API_KEY === undefined
            ? 'o secret ASAAS_API_KEY no Environment (a chave da nossa conta no Asaas)'
            : 'definir os prazos (BILLING_*)',
      },
    }
  }

  const ambiente = ambienteDoAsaas(env)
  const { politica } = inicio
  const token = env.ASAAS_WEBHOOK_AUTH_TOKEN
  return {
    ...base,
    mensalidade: {
      ligada: true,
      ambiente,
      ambienteDaChave: ambienteDaChave(env.ASAAS_API_KEY),
      conta: criarContaAsaas({ ambiente, apiKey: env.ASAAS_API_KEY }),
      webhook:
        token === undefined || env.ASAAS_WEBHOOK_BASE_URL === undefined
          ? null
          : { url: `${env.ASAAS_WEBHOOK_BASE_URL}/webhooks/asaas/plataforma`, authToken: token },
      emailDeAlerta: env.AVISO_PARCEIRO_EMAIL ?? 'eibuddyerp@gmail.com',
      prazos:
        `${politica.diasDeTeste} dias de teste, aviso ${politica.diasDeAvisoDoFimDoTeste} antes, ` +
        `bloqueio ${politica.diasDeTolerancia + politica.diasDeAvisoDoBloqueio} dias depois do vencimento`,
    },
  }
}

/**
 * O ensaio da mensalidade contra o Asaas — NR-268. `undefined` sem chave.
 */
export function buildEnsaioDeps(): EnsaioDeps | undefined {
  if (env.ASAAS_API_KEY === undefined) return undefined
  const ambiente = ambienteDoAsaas(env)
  const acesso = { ambiente, apiKey: env.ASAAS_API_KEY }
  return {
    ambiente,
    provider: criarProvedorDeAssinaturaAsaas(acesso),
    conta: criarContaAsaas(acesso),
    novoId: randomUUID,
    agora: () => new Date(),
  }
}

/**
 * A situacao da assinatura para o plugin de sessao — RF-117: loja restrita ou
 * cancelada so le. Sem assinatura = `null`, e ninguem e barrado.
 */
export function buildSituacaoDaAssinatura(): SituacaoDaAssinatura {
  const subscriptions = createSubscriptionRepository(getClient(env.DATABASE_URL))
  return async (companyId) => (await subscriptions.findByCompany(companyId))?.status ?? null
}

/** A pasta dos arquivos das lojas — NR-285, DEC-030. */
const buildArquivosEmDisco = () => createArquivosEmDisco(env.ARQUIVOS_DIR)

/** Foto do produto e anexo do chamado — NR-285. */
export function buildArquivosDeps(): ArquivosDeps {
  return {
    files: createFileRepository(getClient(env.DATABASE_URL)),
    storage: buildArquivosEmDisco(),
    newId: randomUUID,
  }
}

export function buildSuporteDeps(): SuporteDeps {
  const sql = getClient(env.DATABASE_URL)
  const users = createUserDirectory(sql)

  return {
    support: createSupportRepository(sql),
    quemEscreve: async (ctx) => (await users.findById(ctx.userId))?.name ?? 'Lojista',
    /* Chamado novo avisa todos os Super Admins por e-mail — DEC-029. */
    alerta: criarAvisoDeChamado({
      /* O envio que LANCA: o aviso conta as falhas, e `send` as engolia (NR-259). */
      email: { send: montarEnvioDeEmail().enviarOuFalhar },
      diretorio: createSupportAlertDirectory(sql),
      webUrl: env.WEB_URL,
    }),
  }
}

/**
 * Baixa e estorno de titulo — NR-029.
 *
 * A trilha e obrigatoria: quem deu a baixa e de quanto e exatamente o que se
 * pergunta quando o caixa nao fecha (US-061). Enquanto `db` nao expuser
 * repositorio de auditoria, ela e de memoria — mesma pendencia das outras.
 */
export function buildBaixasDeps(): BaixasDeps {
  const sql = getClient(env.DATABASE_URL)
  return {
    uow: createSettlementUnitOfWork(sql),
    settlements: createSettlementQueries(sql),
    bankAccounts: createBankAccountRepository(sql),
  }
}

/**
 * Direitos do titular — NR-086, RF-125, RF-127.
 *
 * `criarPacote` e fabrica e nao instancia: um pacote compartilhado entre
 * requisicoes juntaria os dados de duas lojas no mesmo arquivo.
 */
export function buildPrivacidadeDeps(): PrivacidadeDeps {
  const sql = getClient(env.DATABASE_URL)
  return {
    source: createExportSource(sql),
    subjects: createDataSubjectRepository(sql),
    criarPacote: criarPacoteDeExportacao,
    storage: buildArquivosEmDisco(),
    /* A exportacao E auditada: "quem baixou a base inteira, e quando" e a
       pergunta que se faz depois de um vazamento. */
    audit: createAuditTrail(sql),
  }
}

/** Plano de contas, classificacao e DRE — NR-077. */
export function buildContabilidadeDeps(): ContabilidadeDeps {
  const sql = getClient(env.DATABASE_URL)
  return {
    accounts: createChartOfAccountsRepository(sql, env.TZ, env.FISCAL_AMBIENTE),
    /* Mesma pendencia das outras: `db` nao expoe repositorio de auditoria. */
    audit: createAuditTrail(sql),
  }
}

/** Custos fixos — NR-110. */
/**
 * As duas consultas que preenchem formulario — NR-072.
 *
 * Nao toca no banco: sao dois adapters de provedor publico e nada mais. Por
 * isso e a unica `build*` deste arquivo sem `getClient` — nao ha tenant, nao
 * ha linha, nao ha auditoria a escrever.
 *
 * `cepLookup` e o MESMO adapter que o cadastro de empresa ja usa para
 * geocodificar. Um provedor, uma configuracao, um lugar para trocar.
 */
export function buildConsultasDeps(): ConsultasDeps {
  return {
    cepLookup: createBrasilApiCepLookup(),
    cnpjLookup: createBrasilApiCnpjLookup(),
  }
}

export function buildCustosFixosDeps(): CustosFixosDeps {
  const sql = getClient(env.DATABASE_URL)
  return {
    fixedCosts: createFixedCostRepository(sql),
    generator: createFixedCostPayableGenerator(sql),
    /* Mesma pendencia das outras: `db` nao expoe repositorio de auditoria. */
    audit: createAuditTrail(sql),
  }
}

/** Custos variaveis — percentual sobre o preco de venda. */
export function buildCustosVariaveisDeps(): CustosVariaveisDeps {
  const sql = getClient(env.DATABASE_URL)
  return {
    variableCosts: createVariableCostRepository(sql),
    audit: createAuditTrail(sql),
  }
}

/** Contas bancarias da loja — RF-073. */
export function buildContasBancariasDeps(): ContasBancariasDeps {
  const sql = getClient(env.DATABASE_URL)
  return {
    bankAccounts: createBankAccountRepository(sql),
    audit: createAuditTrail(sql),
  }
}

/** Taxas de recebimento da loja — DEC-027 (NR-223). */
export function buildTaxasDeRecebimentoDeps(): TaxasDeRecebimentoDeps {
  const sql = getClient(env.DATABASE_URL)
  return {
    feeSettings: createPaymentFeeSettingsRepository(sql),
    audit: createAuditTrail(sql),
  }
}

/** Cadastro de fornecedor — NR-191. */
export function buildCadastroDeFornecedoresDeps(): CadastroDeFornecedoresDeps {
  const sql = getClient(env.DATABASE_URL)
  return {
    suppliers: createSupplierRepository(sql),
    audit: createAuditTrail(sql),
  }
}

/** Abertura e fechamento de caixa — NR-157. */
export function buildCaixaDeps(): CaixaDeps {
  const sql = getClient(env.DATABASE_URL)
  return {
    cash: createCashRegister(sql),
    audit: createAuditTrail(sql),
  }
}

/** Entrada de mercadoria — NR-158. */
export function buildComprasDeps(): ComprasDeps {
  const sql = getClient(env.DATABASE_URL)
  return {
    uow: createPurchaseUnitOfWork(sql),
    queries: createPurchaseQueries(sql),
    ids: { next: () => randomUUID() },
  }
}

/** Orcamento — NR-159. */
export function buildOrcamentosDeps(): OrcamentosDeps {
  const sql = getClient(env.DATABASE_URL)
  return {
    quotes: createQuoteRepository(sql, env.TZ),
    audit: createAuditTrail(sql),
    timeZone: env.TZ,
  }
}

/** Lista de espera do pre-lancamento — NR-111. */
export function buildWaitlistDeps(): WaitlistRouteDeps {
  const sql = getClient(env.DATABASE_URL)
  return {
    waitlist: createWaitlistRepository(sql),
    platformAdmin: createPlatformAdminAccess(sql),
    waitlistAdminKey: env.WAITLIST_ADMIN_KEY,
  }
}

/**
 * O quadro de CRM e a equipe — NR-109.
 *
 * `team` le `company_users` direto — nao ha nada de CRM na porta, so o
 * seletor de responsavel do card e o unico consumidor por enquanto.
 */
export function buildCrmDeps(): CrmRouteDeps {
  const sql = getClient(env.DATABASE_URL)
  return {
    crm: createCrmRepository(sql),
    team: createTeamRepository(sql),
    /* Criar, mover e comentar card entram na trilha — RF-123. */
    audit: createAuditTrail(sql),
  }
}

/**
 * Configuracao da emissao fiscal — NR-042, RF-004.
 *
 * LANCA sem `SECRETS_KEY`, e nao guarda em texto puro. Um caminho alternativo
 * "sem cifragem para desenvolvimento" seria o jeito mais provavel de um token
 * de producao acabar legivel no banco: ninguem lembra de trocar de volta.
 */
export function buildFiscalDeps(): CredenciaisFiscaisDeps {
  if (env.SECRETS_KEY === undefined) {
    throw new Error(
      'SECRETS_KEY nao definida: sem ela nao ha como cifrar o token e o certificado do ' +
        'lojista. Gere com `openssl rand -base64 32` e defina no ambiente.',
    )
  }

  const sql = getClient(env.DATABASE_URL)
  const chave = lerChaveDeSegredo(env.SECRETS_KEY)
  const fiscalCredentials = createFiscalCredentials(sql, chave, { ambiente: env.FISCAL_AMBIENTE })
  const baseUrl = env.FOCUS_WEBHOOK_BASE_URL
  return {
    ambiente: env.FISCAL_AMBIENTE,
    fiscalCredentials,
    /* Sem o token da revenda, nada vai para a Focus — e a tela diz isso. */
    ...(env.FOCUS_REVENDA_TOKEN === undefined
      ? {}
      : {
          cadastroFocus: criarCadastroDeEmpresasFocus({ tokenDaRevenda: env.FOCUS_REVENDA_TOKEN }),
        }),
    /* Sem o endereco publico, nenhum gatilho e cadastrado: a Focus nao teria
       onde avisar. A NFS-e segue pela consulta do worker — NR-245. */
    ...(baseUrl === undefined
      ? {}
      : {
          garantirGatilhoNfsen: (empresa) =>
            garantirGatilhoNfsen(
              {
                credenciais: fiscalCredentials,
                gatilhos: criarGatilhosFocus({ ambiente: env.FISCAL_AMBIENTE }),
                baseUrl,
                chave,
              },
              empresa,
            ),
        }),
  }
}

/**
 * O aviso da Focus sobre a NFS-e — NR-245.
 *
 * Ligado sempre que ha `SECRETS_KEY`, mesmo sem `FOCUS_WEBHOOK_BASE_URL`: o
 * endereco so decide se gatilhos NOVOS sao cadastrados, e um que ja existe
 * continua avisando se alguem tirar a variavel. Sem a chave nao ha segredo a
 * conferir, e a rota responde 503.
 */
export function buildFocusWebhookDeps(): FocusWebhookDeps | undefined {
  if (env.SECRETS_KEY === undefined) return undefined
  const fila = createServiceInvoiceQueue(getRedis())
  return {
    chave: lerChaveDeSegredo(env.SECRETS_KEY),
    consultarAgora: (check) => fila.enqueueCheck(check, 0),
  }
}

/**
 * Emissao da nota — NR-042, RNF-004.
 *
 * A fila usa o MESMO Redis do limitador (`getRedis()`), e nao uma conexao
 * propria: sao o mesmo servidor, e duas conexoes por processo custam duas
 * reconexoes toda vez que ele oscila.
 */
export function buildEmissaoDeps(): EmissaoDeps {
  const sql = getClient(env.DATABASE_URL)
  const store = createInvoiceStore(sql, env.FISCAL_AMBIENTE)

  return {
    ambiente: env.FISCAL_AMBIENTE,
    sales: createSaleFiscalReader(sql),
    queue: createInvoiceQueue(getRedis(), env.FISCAL_AMBIENTE),
    store,
    /*
     * A reconciliacao usa o emissor REAL quando ha chave e credenciais, e o
     * falso quando nao ha — o mesmo criterio do worker. Consultar com o falso
     * nao inventa nota: ele devolve o que a guarda tem.
     */
    invoices: montarEmissorDaApi(sql, store),
    /* O cancelamento da nota (RF-050) entra na trilha. */
    audit: createAuditTrail(sql),
    ...montarProntidaoFiscal(sql),
    xml: montarXmlDaNota(sql),
    usage: usageRecorder,
  }
}

/**
 * De onde sai o XML que o lojista baixa — NR-267. O guardado no banco e, se o job
 * ainda nao passou, o da Focus na hora.
 */
function montarXmlDaNota(sql: ReturnType<typeof getClient>): GetInvoiceXmlDeps {
  const archive = createInvoiceXmlArchive(sql, env.FISCAL_AMBIENTE)
  if (env.FISCAL_PROVIDER === 'fake' || env.SECRETS_KEY === undefined) return { archive }
  return {
    archive,
    downloader: criarBaixadorDeXmlFocus({
      ambiente: env.FISCAL_AMBIENTE,
      credenciais: createFiscalCredentials(sql, lerChaveDeSegredo(env.SECRETS_KEY), {
        ambiente: env.FISCAL_AMBIENTE,
      }),
    }),
  }
}

/**
 * A loja pode emitir? — NR-265. So existe quando o servidor fala com a Focus.
 *
 * O token de emissao nasce do cadastro aceito na Focus. Sem ele o worker
 * LANCAVA, tentava cinco vezes e desistia, com a tela dizendo "a nota ainda esta
 * sendo processada". Aqui o lojista le na hora o que a Focus disse, que ja estava
 * guardado e so aparecia em Empresa.
 */
function montarProntidaoFiscal(sql: ReturnType<typeof getClient>): Pick<EmissaoDeps, 'readiness'> {
  if (env.FISCAL_PROVIDER === 'fake' || env.SECRETS_KEY === undefined) return {}
  const credenciais = createFiscalCredentials(sql, lerChaveDeSegredo(env.SECRETS_KEY), {
    ambiente: env.FISCAL_AMBIENTE,
  })
  return {
    readiness: {
      blockedBecause: async (companyId) => {
        const s = await credenciais.situacao(companyId)
        return s.temToken ? undefined : motivoDeNaoEmitir(s.focusErro)
      },
    },
  }
}

export function motivoDeNaoEmitir(focusErro: string | null): string {
  const oQueFazer =
    focusErro ??
    'O cadastro fiscal da loja ainda não foi feito: envie o certificado digital A1 e confira o ' +
      'endereço (para NFC-e, também o CSC).'
  return `A emissão de notas ainda não está liberada. ${oQueFazer} Resolva em Empresa e peça a nota de novo.`
}

/**
 * O emissor que a api usa para CONSULTAR — NR-042, RF-053.
 *
 * A api nao emite: quem emite e o worker, pela fila. Mas reconciliar
 * contingencia e uma leitura, e ela acontece quando a tela pergunta.
 *
 * Sem `SECRETS_KEY` cai no falso, e nao lanca: aqui a consequencia de nao ter
 * chave e "a reconciliacao nao encontra nada", que e o mesmo que ela encontra
 * quando nao ha contingencia. No worker e diferente — la a falta de chave
 * significaria emitir sem poder, e por isso la ela LANCA.
 */
function montarEmissorDaApi(
  sql: ReturnType<typeof getClient>,
  store: ReturnType<typeof createInvoiceStore>,
): InvoiceIssuer {
  /* `fake`: a nota que o worker emitiu esta no banco, e e la que se consulta e
     cancela. Ir a Focus por ela era um erro 500 na tela — o mesmo que a NR-246
     corrigiu na NFS-e. */
  if (env.FISCAL_PROVIDER === 'fake') {
    return criarEmissorFalsoComGuarda(store, providerFaults?.invoices)
  }
  if (env.SECRETS_KEY === undefined) return createFakeInvoiceIssuer()

  return criarEmissorFocusNfe({
    /* O mesmo ambiente em que o worker emite: consultar em homologacao uma nota
       emitida em producao nunca a encontraria (era fixo ate a NR-183). */
    ambiente: env.FISCAL_AMBIENTE,
    credenciais: createFiscalCredentials(sql, lerChaveDeSegredo(env.SECRETS_KEY), {
      ambiente: env.FISCAL_AMBIENTE,
    }),
    store,
  })
}

/**
 * NFS-e nacional da venda — DEC-031, NR-241.
 *
 * A api PEDE (enfileira o envio), mostra o estado e cancela; quem envia e
 * consulta de novo e o worker. O emissor daqui so CONSULTA e CANCELA.
 */
export function buildNfseDeps(): NfseDeps {
  const sql = getClient(env.DATABASE_URL)
  return {
    nfse: createServiceInvoiceRepository(sql, env.FISCAL_AMBIENTE),
    queue: createServiceInvoiceQueue(getRedis()),
    cities: createBrasilApiIbgeLookup(),
    issuer: montarEmissorNfsenDaApi(sql),
    audit: createAuditTrail(sql),
    ...montarProntidaoFiscal(sql),
    ...montarGatilhoDaNfse(sql),
    usage: usageRecorder,
  }
}

/**
 * O gatilho da NFS-e garantido a cada PEDIDO de nota — NR-264.
 *
 * Salvar Empresa ja o cadastra (NR-245), mas so no ambiente daquele momento.
 * Depois da virada para producao, nenhuma loja teria gatilho la ate salvar
 * Empresa de novo, e ninguem saberia que precisa. Pedir a nota e o momento em
 * que ele passa a fazer falta — e, com o gatilho ja cadastrado, isto e uma
 * leitura no banco e mais nada.
 *
 * Vazio quando a api nao fala com a Focus ou nao tem endereco publico: a nota
 * segue pela consulta do worker, como sempre.
 */
function montarGatilhoDaNfse(sql: ReturnType<typeof getClient>): Pick<NfseDeps, 'garantirGatilho'> {
  const baseUrl = env.FOCUS_WEBHOOK_BASE_URL
  if (env.SECRETS_KEY === undefined || env.FISCAL_PROVIDER === 'fake' || baseUrl === undefined) {
    return {}
  }

  const chave = lerChaveDeSegredo(env.SECRETS_KEY)
  const credenciais = createFiscalCredentials(sql, chave, { ambiente: env.FISCAL_AMBIENTE })
  const gatilhos = criarGatilhosFocus({ ambiente: env.FISCAL_AMBIENTE })
  /* Dois pedidos seguidos da mesma loja nao criam dois gatilhos na Focus. */
  const emAndamento = new Set<string>()

  return {
    garantirGatilho: async (companyId) => {
      if (emAndamento.has(companyId)) return
      emAndamento.add(companyId)
      try {
        const cnpj = await credenciais.cnpjDe(companyId)
        if (cnpj === undefined) return
        await garantirGatilhoNfsen(
          { credenciais, gatilhos, baseUrl, chave },
          /* Quem esta pedindo NFS-e emite NFS-e. */
          { companyId, cnpj, emiteNfse: true },
        )
      } finally {
        emAndamento.delete(companyId)
      }
    },
  }
}

/**
 * Sem `SECRETS_KEY` nao ha token de lojista para ler, e a api fica com um
 * emissor que nao sai do banco: a consulta nao acha nada (quem acompanha a
 * nota e o worker) e o cancelamento so marca — o mesmo comportamento do modo
 * falso do worker, onde nenhuma nota chega a provedor nenhum.
 *
 * O mesmo com `FISCAL_PROVIDER=fake` (NR-246): o worker emite no falso, e
 * perguntar a Focus por uma nota que so existe la e, para empresa sem token,
 * um erro que derrubava a tela.
 */
function montarEmissorNfsenDaApi(
  sql: ReturnType<typeof getClient>,
): Pick<ServiceInvoiceIssuer, 'consult' | 'cancel'> {
  if (env.SECRETS_KEY === undefined || env.FISCAL_PROVIDER === 'fake') {
    const falso: Pick<ServiceInvoiceIssuer, 'consult' | 'cancel'> = {
      consult: async () => undefined,
      cancel: async () => ({ status: 'cancelled' }),
    }
    return providerFaults?.serviceInvoiceQueries(falso) ?? falso
  }

  return criarEmissorNfsenFocus({
    ambiente: env.FISCAL_AMBIENTE,
    credenciais: createFiscalCredentials(sql, lerChaveDeSegredo(env.SECRETS_KEY), {
      ambiente: env.FISCAL_AMBIENTE,
    }),
  })
}

/** Cobrar o cliente pelo WhatsApp da loja — US-033, NR-271. */
export function buildCobrancasDeps(): ManualChargeDeps {
  const sql = getClient(env.DATABASE_URL)
  return {
    receivables: createReceivableRepository(sql),
    customers: createCustomerRepository(sql),
    consents: createWhatsappConsentRepository(sql),
    companies: createCompanyRepository(sql),
    chargeLog: createChargeLog(sql),
    usage: usageRecorder,
  }
}

export function buildContasDeps(): ContasDeps {
  const sql = getClient(env.DATABASE_URL)
  return {
    uow: createPayableUnitOfWork(sql),
    queries: createPayableQueries(sql),
    receivables: createReceivableRepository(sql),
    receivablesUow: createManualReceivableUnitOfWork(sql),
    accounts: createChartOfAccountsRepository(sql, env.TZ, env.FISCAL_AMBIENTE),
    settlementTotals: createSettlementTotals(sql, env.TZ),
    timeZone: env.TZ,
    ids: { next: () => randomUUID() },
    /* Mesma pendencia da autenticacao: `db` nao expoe repositorio de
       auditoria, entao a trilha do lancamento fica em memoria. */
  }
}

/**
 * Por que o assistente nao pode ser servido — ADR-0010, NR-060, NR-254.
 *
 * Devolve o motivo, ou `undefined` quando da para servir. Repare no que ela
 * NAO faz: derrubar o processo. Quem chama desliga so o assistente.
 *
 * So a chave decide. O assistente do lojista (web e WhatsApp) e produto: com
 * `OPENAI_API_KEY` ele monta em qualquer ambiente. `AGENT_HARNESS` NAO entra
 * aqui — ate a NR-254 entrava, e o webhook do WhatsApp em producao ficava sem
 * agente mesmo com chave e Meta configuradas. O porteiro de engenharia (Studio)
 * e o `motivoDoStudioIndisponivel`.
 *
 * Recusa de boot fica para falha de SEGURANCA, onde servir seria ativamente
 * nocivo: RLS furada (vaza linha de outra loja) e `AUTH_PROVIDER=fake`
 * (qualquer um entra como qualquer um). Assistente ausente nao vaza nada de
 * ninguem — derrubava venda, financeiro e estoque junto por tabela.
 */
export function motivoDoAgenteIndisponivel(): string | undefined {
  if (env.OPENAI_API_KEY === undefined) {
    return (
      'OPENAI_API_KEY ausente: o assistente fica indisponivel e o restante da API segue. ' +
      'Defina a chave para montar o modelo (ADR-0010).'
    )
  }

  return undefined
}

/**
 * Por que o Mastra Studio nao pode ser servido — FR-001b, NR-121.
 *
 * O Studio e ferramenta de ENGENHARIA: escolhe a loja por preset de fixture,
 * sem sessao de lojista. Em producao ele so sobe com `AGENT_HARNESS=1`
 * (staging). Fora de producao, basta o assistente estar de pe.
 */
export function motivoDoStudioIndisponivel(): string | undefined {
  const doAgente = motivoDoAgenteIndisponivel()
  if (doAgente !== undefined) return doAgente

  if (env.NODE_ENV === 'production' && !env.AGENT_HARNESS) {
    return (
      'Studio do assistente desligado em producao (FR-001b). ' +
      'Defina AGENT_HARNESS=1 so para staging de engenharia.'
    )
  }

  return undefined
}

function modeloDoAgente(): CreateBuddyBrainOptions['model'] {
  if (env.OPENAI_API_KEY === undefined) {
    /* Inalcancavel: `motivoDoAgenteIndisponivel` ja barrou antes de construir
       nada. Fica pelo estreitamento de tipo. */
    throw new Error('OPENAI_API_KEY ausente: o assistente nao monta (ADR-0010).')
  }

  /* A chave vai na configuracao do modelo, e nao em `process.env`: trocar de
     provedor e trocar a string de `AGENT_MODEL`, sem estado global. */
  return { id: env.AGENT_MODEL as `${string}/${string}`, apiKey: env.OPENAI_API_KEY }
}

/**
 * Runtime do assistente — NR-060, ADR-0010, FR-001b.
 *
 * Canal do app: `POST /agent/messages` com a sessao autenticada do lojista
 * (a tela de assistente da web, NR-254). `companyId`, papel e situacao da
 * assinatura vem do contexto da sessao, nunca do body. O mesmo runtime vai
 * para o webhook do WhatsApp. Confirmacoes vao para `createConfirmationStore` (Postgres);
 * historico para `createConversationStore` (NR-062). `InMemoryConfirmations`
 * e `InMemoryConversationStore` ficam so no teste unitario do agente.
 */
/** Runtime HTTP + diretorio de fixture do Studio, se o arquivo carregou. */
export type AgentComposition = {
  readonly runtime: AgentRuntime
  readonly studioDirectory?: FixturePeerDirectory
  readonly rotulosDoOperador?: (ids: {
    readonly userId: string
    readonly companyId: string
  }) => Promise<RotulosDoOperador>
}

/**
 * Presets ausentes/invalidos nao derrubam o HTTP: o Studio e que deixa de
 * montar. O aviso no log e o que faz alguem notar.
 */
function tentarDiretorioStudio(): FixturePeerDirectory | undefined {
  try {
    const arquivo = loadStudioPresets(env.AGENT_STUDIO_PRESETS)
    return new FixturePeerDirectory(arquivo.presets)
  } catch (erro) {
    console.warn(
      JSON.stringify({
        level: 40,
        msg: 'studio presets nao carregados — adapter nao monta; HTTP do assistente segue',
        motivo: motivoDoErro(erro),
      }),
    )
    return undefined
  }
}

/** `null` = sem runtime utilizavel; a rota do assistente responde 503. */

/**
 * Gateway de pagamento do lojista — NR-044, ADR-0004.
 *
 * `undefined` quando falta `SECRETS_KEY`: sem chave nao da para decifrar a
 * credencial da subconta, e um gateway que nao consegue autenticar so
 * produziria erro na hora da cobranca. Quem consome trata a ausencia — a
 * cobranca sai sem link, em vez de nao sair.
 *
 * O segredo do webhook e da PLATAFORMA, nao da loja: o corpo precisa ser
 * verificado antes de saber de qual empresa ele fala, entao nao da para
 * resolver uma chave por empresa nesse ponto.
 */
function montarGatewayAsaas() {
  if (env.SECRETS_KEY === undefined) return undefined

  const sql = getClient(env.DATABASE_URL)
  return criarGatewayAsaas({
    ambiente: ambienteDoAsaas(env),
    credenciais: createPaymentCredentials(sql, lerChaveDeSegredo(env.SECRETS_KEY)),
    ...(env.ASAAS_WEBHOOK_AUTH_TOKEN === undefined
      ? {}
      : { webhookSecret: env.ASAAS_WEBHOOK_AUTH_TOKEN }),
  })
}

/**
 * De onde sai o link da cobranca. Com a falha simulada ligada e o gateway falso,
 * que ate entao so existia nos testes: sem ele nao havia como derrubar o
 * pagamento com o sistema no ar (NR-422). O webhook continua lendo pelo Asaas.
 */
export function montarGatewayDePagamento(): PaymentGateway | undefined {
  if (providerFaults === undefined) return montarGatewayAsaas()
  /* Um por processo: e na memoria dele que a mesma cobranca volta igual. */
  gatewayFalso ??= providerFaults.payments(createFakePaymentGateway())
  return gatewayFalso
}

let gatewayFalso: PaymentGateway | undefined

/**
 * O webhook da mensalidade — RNF-028, NR-063.
 *
 * `undefined` sem a chave da conta-pai, o token de aviso OU os prazos. Os
 * tres sao necessarios juntos: sem chave nao ha provedor, sem token nao ha
 * como autenticar o aviso, e sem prazos a maquina de estados nao sabe decidir.
 * A rota responde 503 nesse caso — e nao 404, que faria o Asaas desativar o
 * webhook depois de algumas falhas.
 */
/**
 * A cobranca das LOJAS — RF-068, NR-044.
 *
 * `undefined` sem cofre de segredo ou sem o token de aviso. O gateway resolve
 * a chave por empresa (cada loja e uma subconta), mas o TOKEN do webhook e da
 * plataforma: o corpo precisa ser conferido antes de se saber de qual loja ele
 * fala, e nesse ponto nao da para buscar segredo por empresa.
 */
function montarCobrancaDasLojas(): WebhookRouteDeps['cobranca'] {
  const gateway = montarGatewayAsaas()
  if (gateway === undefined) return undefined

  const sql = getClient(env.DATABASE_URL)
  return {
    uow: createSettlementUnitOfWork(sql),
    charges: createCustomerChargeRepository(sql),
    readWebhook: gateway.readWebhook,
    inbox: createWebhookInbox(sql),
  }
}

/**
 * Webhook do WhatsApp — NR-046.
 *
 * O remetente Meta e o `PeerDirectory` do agente vivem SOMENTE aqui: o harness
 * (`buildAgentUseCases`) nao manda mensagem a cliente, e o worker continua no
 * `createFakeMessageSender`.
 * O diretorio chama `abrirCanal` com o repositorio real; nao vai para o Studio.
 */
export function buildWhatsAppWebhookDeps(
  agent: AgentComposition | null = null,
): WhatsAppWebhookRouteDeps {
  const verificacao =
    env.WHATSAPP_VERIFY_TOKEN === undefined ? undefined : { verifyToken: env.WHATSAPP_VERIFY_TOKEN }

  if (
    env.WHATSAPP_PROVIDER !== 'meta' ||
    env.WHATSAPP_API_TOKEN === undefined ||
    env.WHATSAPP_PHONE_NUMBER_ID === undefined ||
    env.WHATSAPP_WEBHOOK_SECRET === undefined
  ) {
    return verificacao === undefined ? {} : { verificacao }
  }

  const sql = getClient(env.DATABASE_URL)
  const vinculos = createPeerDirectory(sql)
  const users = createUserDirectory(sql)
  const companies = createCompanyRepository(sql)
  const situacaoDaAssinatura = buildSituacaoDaAssinatura()

  const peers: AgentPeerDirectory = {
    resolve: async (peer) => {
      const resultado = await abrirCanal(
        { peers: vinculos },
        { telefone: peer, requestId: 'whatsapp-webhook', agora: new Date() },
      )
      if (resultado.status === 'silencio') return null
      const { companyId, userId } = resultado.ctx
      const rotulos = await buscarRotulosDoOperador(users, companies, { userId, companyId })
      /* Loja restrita so le — RF-117, tambem pelo WhatsApp. */
      const subscriptionStatus = await situacaoDaAssinatura(companyId)
      return { companyId, userId, role: 'owner', ...rotulos, subscriptionStatus }
    },
  }

  const runtime =
    agent === null ? undefined : ({ ...agent.runtime, peers } satisfies AgentComposition['runtime'])

  return {
    ...(verificacao === undefined ? {} : { verificacao }),
    meta: {
      remetente: criarRemetenteMeta({
        phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID,
        apiToken: env.WHATSAPP_API_TOKEN,
        webhookSecret: env.WHATSAPP_WEBHOOK_SECRET,
        baseUrl: env.WHATSAPP_API_BASE_URL,
      }),
      peers,
      inbox: createWebhookInbox(sql),
      pendingReplies: createPendingReplyStore(sql),
      ...(runtime === undefined ? {} : { runtime }),
      ...(runtime === undefined ? {} : { executarTurno: (rt, input) => processMessage(rt, input) }),
    },
  }
}

export function buildWebhookDeps(): WebhookRouteDeps {
  const inicio = montarInicioDoTeste()
  const cobranca = montarCobrancaDasLojas()

  if (
    env.ASAAS_API_KEY === undefined ||
    env.ASAAS_WEBHOOK_AUTH_TOKEN === undefined ||
    inicio === undefined
  ) {
    /* A cobranca das lojas nao depende da assinatura: uma pode existir sem a
       outra, e retornar `{}` aqui desligaria as duas por causa de uma. */
    return cobranca === undefined ? {} : { cobranca }
  }

  const provedor = criarProvedorDeAssinaturaAsaas({
    ambiente: ambienteDoAsaas(env),
    apiKey: env.ASAAS_API_KEY,
    webhookAuthToken: env.ASAAS_WEBHOOK_AUTH_TOKEN,
  })

  return {
    assinatura: {
      subscriptions: inicio.subscriptions,
      politica: inicio.politica,
      readWebhook: provedor.readWebhook,
      referenceOf: provedor.referenceOf,
      inbox: createWebhookInbox(getClient(env.DATABASE_URL)),
    },
    ...(cobranca === undefined ? {} : { cobranca }),
  }
}

export function buildAgentUseCases({
  errorReporter,
}: { readonly errorReporter?: ErrorReporter | undefined } = {}): AgentUseCases {
  const sales = buildSaleDeps()
  const cadastro = buildCadastroDeps()
  const contas = buildContasDeps()
  const estoque = buildEstoqueDeps()
  const baixas = buildBaixasDeps()
  const agenda = buildAgendaDeps()
  const relatorios = buildRelatoriosDeps()
  const contabilidade = buildContabilidadeDeps()

  return {
    listSales: (ctx, input) => listSales(sales, ctx, input),
    resolveProductId: (ctx, ref) => resolveProductRef(cadastro, ctx, ref),
    resolveCustomerId: (ctx, ref) =>
      resolveCustomerRef({ customers: cadastro.customers }, ctx, ref),
    listReceivables: (ctx) => listReceivables(contas, ctx),
    checkStock: (ctx, input) => checkStock(estoque, ctx, input),
    checkStockByQuery: (ctx, input) =>
      checkStockByQuery(
        /* `retrieval` junto: "tem coca 2l?" precisa achar o produto antes de
           consultar o saldo dele — RF-102. */
        { products: cadastro.products, retrieval: cadastro.retrieval, inventory: estoque },
        ctx,
        input,
      ),
    checkCustomerWalletByQuery: (ctx, input) =>
      checkCustomerWalletByQuery({ customers: cadastro.customers }, ctx, input),
    listPayables: (ctx) => listPayables(contas.queries, ctx),
    registerCustomer: (ctx, input) => registerCustomer(cadastro, ctx, input),
    registerSale: (ctx, input) =>
      registerSale(
        sales,
        {
          ...ctx,
          idempotencyKey: ctx.idempotencyKey ?? `agent:${ctx.requestId}`,
        },
        input,
      ),
    searchProducts: (ctx, input) =>
      searchProducts(cadastro, ctx, {
        ...(input.q === undefined || input.q.trim() === '' ? {} : { termo: input.q }),
        limite: input.pageSize,
      }),
    revenueByMonth: (ctx, input) => buildRevenueByMonth(relatorios, ctx, input),
    buildDre: (ctx, input) => buildDre(contabilidade, ctx, input),
    /* NR-117: os MESMOS casos de uso das telas — RF-140/141/142 pedem isso com
       todas as letras. Reimplementar aqui seria ter duas regras de cadastro
       divergindo em silencio, que e o que a promessa "app e WhatsApp acionam as
       mesmas regras" existe para impedir. */
    registerProduct: (ctx, input) => registerProductWithStock(cadastro, ctx, input),
    createPayable: (ctx, input) => createPayable(contas, ctx, input),
    createReceivable: (ctx, input) => createReceivable({ uow: contas.receivablesUow }, ctx, input),
    /* NR-118: baixa e ajuste tambem saem dos casos de uso das telas. */
    settlePayable: (ctx, input) => settlePayable(baixas, ctx, input),
    settleReceivable: (ctx, input) => settleReceivable(baixas, ctx, input),
    adjustStock: (ctx, input) => adjustStock(estoque, ctx, input),
    /* NR-119: agenda tambem sai do caso de uso da tela (US-043, US-045). */
    createAppointment: (ctx, input) => createAppointment(agenda, ctx, input),
    cancelSale: (ctx, input) => cancelSale(sales, ctx, input),
    listDayAppointments: (ctx, input) => listDayAppointments(agenda, ctx, input),
    sendCustomerCharge: (ctx, input) =>
      sendCustomerCharge(
        {
          receivables: contas.receivables,
          customers: cadastro.customers,
          /* Sem `messages`: falar com o cliente da loja espera um modelo aprovado
             pela Meta. O falso que ficava aqui fazia o Buddy dizer "enviada", em
             producao, para uma mensagem que nao existia — NR-436. */
          /* Com conta de recebimento configurada, a cobranca leva link
             (RF-068). Sem ela, sai so com valor e vencimento. */
          gateway: montarGatewayDePagamento(),
          onPaymentLinkFailure: paymentLinkFailureLog(errorReporter),
          /* O caminho de volta do link: sem isto, o cliente paga e nenhum
             titulo baixa — silenciosamente. */
          charges: createCustomerChargeRepository(getClient(env.DATABASE_URL)),
          /* O aceite de VERDADE, das colunas de `customers` — RF-016, NR-046.
             Era um objeto fixo que dizia "autorizou em 2026-01-01" para todo
             cliente identificado: o bloqueio de `sendCustomerCharge` rodava
             contra um leitor que nunca dizia nao. */
          consents: cadastro.consents,
          /* Data e canal em cada titulo cobrado — RF-069. */
          chargeLog: createChargeLog(getClient(env.DATABASE_URL)),
          companies: cadastro.companies,
          usage: usageRecorder,
        },
        ctx,
        input,
      ),
    searchCustomers: (ctx, input) => searchCustomers({ customers: cadastro.customers }, ctx, input),
    rankCustomers: (ctx, input) => rankCustomers(relatorios, ctx, input),
    rankProducts: (ctx, input) => rankProducts(relatorios, ctx, input),
    updateCustomer: (ctx, customerId, input) => updateCustomer(cadastro, ctx, customerId, input),
    updateProduct: (ctx, productId, input) => updateProduct(cadastro, ctx, productId, input),
    deleteCustomer: (ctx, customerId) => deleteCustomer(cadastro, ctx, customerId),
    deleteProduct: (ctx, productId) => deleteProduct(cadastro, ctx, productId),
  }
}

/** Quem tinha teto ficou sem: a troca de nome nao pode passar em silencio — NR-409. */
function avisarTetoAposentado(): void {
  if (env.AGENT_MONTHLY_BUDGET_CENTS === undefined) return
  console.warn(
    JSON.stringify({
      level: 40,
      msg: 'AGENT_MONTHLY_BUDGET_CENTS nao tem mais efeito — use AGENT_MONTHLY_BUDGET_USD_CENTS, em centavos de dolar',
      tetoAtivo: env.AGENT_MONTHLY_BUDGET_USD_CENTS !== undefined,
    }),
  )
}

/**
 * `null` = sem runtime utilizavel; a rota do assistente responde 503.
 *
 * `model` troca so o modelo, e dispensa a chave: e como o teste ponta a ponta
 * conversa com o resto montado de verdade — NR-418. A api nunca o passa.
 */
export async function buildAgentDeps({
  model,
  errorReporter,
}: {
  readonly model?: CreateBuddyBrainOptions['model']
  readonly errorReporter?: ErrorReporter
} = {}): Promise<AgentComposition | null> {
  if (model === undefined && motivoDoAgenteIndisponivel() !== undefined) return null

  const useCases = tracedAll(buildAgentUseCases({ errorReporter }))
  /* Presets de fixture so quando o Studio pode subir: em producao sem
     harness eles nao tem uso, e o aviso de "presets ausentes" seria ruido. */
  const studioDirectory =
    motivoDoStudioIndisponivel() === undefined ? tentarDiretorioStudio() : undefined
  const sql = getClient(env.DATABASE_URL)
  const users = createUserDirectory(sql)
  const companies = createCompanyRepository(sql)
  const aiTurns = createAiTurnRepository(sql, env.TZ)
  avisarTetoAposentado()

  return {
    runtime: createAgentRuntime({
      useCases,
      model: model ?? modeloDoAgente(),
      usage: usageRecorder,
      timeZone: env.TZ,
      confirmations: createConfirmationStore(sql),
      aiTurns,
      ...(env.AGENT_MONTHLY_BUDGET_USD_CENTS === undefined
        ? {}
        : {
            aiBudget: { aiTurns, monthlyBudgetUsdCents: env.AGENT_MONTHLY_BUDGET_USD_CENTS },
          }),
      ...(studioDirectory === undefined ? {} : { peers: studioDirectory }),
      ...(errorReporter === undefined
        ? {}
        : { reportFailure: agentFailureReporter(errorReporter) }),
      /* HTTP app e Studio wa seguem identidades distintas (`app:` vs `wa:`). */
      conversations: createConversationStore(sql),
    }),
    rotulosDoOperador: (ids) => buscarRotulosDoOperador(users, companies, ids),
    ...(studioDirectory === undefined ? {} : { studioDirectory }),
  }
}
