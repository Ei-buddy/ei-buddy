import Fastify from 'fastify'
import {
  motivoDoAgenteIndisponivel,
  motivoDoStudioIndisponivel,
  assertAuthUsavelEmProducao,
  avisoDoEnderecoDaWeb,
  buildAgendaDeps,
  buildAgentDeps,
  buildAuthDeps,
  buildCadastroDeps,
  buildConciliacaoDeps,
  buildConnectionsDeps,
  buildConsultasDeps,
  buildContabilidadeDeps,
  buildCustosFixosDeps,
  buildCustosVariaveisDeps,
  buildCaixaDeps,
  buildCadastroDeFornecedoresDeps,
  buildTaxasDeRecebimentoDeps,
  buildContasBancariasDeps,
  buildWaitlistDeps,
  buildWebhookDeps,
  buildWhatsAppWebhookDeps,
  buildEmissaoDeps,
  buildErrorReporting,
  buildPerformanceMonitor,
  buildTeamAlerts,
  buildNfseDeps,
  buildFocusWebhookDeps,
  buildFiscalDeps,
  buildCobrancasDeps,
  buildContasDeps,
  buildCrmDeps,
  buildBaixasDeps,
  buildEstoqueDeps,
  buildComprasDeps,
  buildOrcamentosDeps,
  buildPrivacidadeDeps,
  buildSuporteDeps,
  buildArquivosDeps,
  buildAssinaturaDeps,
  buildSituacaoDaAssinatura,
  buildAuditoriaDeps,
  buildRelatoriosDeps,
  getRedis,
  buildSaleDeps,
  buildClosedAccountsDeps,
  buildUsageEvents,
  buildUsageEventsDeps,
  checkDatabase,
  checkIsolation,
  checkRedis,
  lerSinaisDasFilas,
  env,
  shutdown,
  modoDoEmail,
} from './composition.js'
import { registerErrorHandler } from './plugins/error-handler.js'
import { registerErrorRate } from './plugins/error-rate.js'
import { registerErrorReporting, reportToolFailure } from './plugins/error-reporting.js'
import { buildLoggerOptions, generateRequestId, registerLogging } from './plugins/logging.js'
import { registerPerformance } from './plugins/performance.js'
import { registerRateLimit } from './plugins/rate-limit.js'
import { registerSession } from './plugins/session.js'
import { registerAdminRoutes } from './routes/admin.js'
import { registerPartnersRoutes } from './routes/partners.js'
import { registerLegalRoutes } from './routes/legal.js'
import { registerAgendaRoutes } from './routes/agenda.js'
import { registerAuthRoutes } from './routes/auth.js'
import { registerCadastroRoutes } from './routes/cadastro.js'
import { registerConciliacaoRoutes } from './routes/conciliacao.js'
import { registerConnectionsRoutes } from './routes/connections.js'
import { registerContabilidadeRoutes } from './routes/contabilidade.js'
import { registerConsultasRoutes } from './routes/consultas.js'
import { registerCustosFixosRoutes } from './routes/custos-fixos.js'
import { registerCustosVariaveisRoutes } from './routes/custos-variaveis.js'
import { registerContasBancariasRoutes } from './routes/contas-bancarias.js'
import { registerCadastroDeFornecedoresRoutes } from './routes/cadastro-fornecedores.js'
import { registerTaxasDeRecebimentoRoutes } from './routes/taxas-de-recebimento.js'
import { registerCaixaRoutes } from './routes/caixa.js'
import { registerWaitlistRoutes } from './routes/waitlist.js'
import { registerWebhookRoutes } from './routes/webhooks.js'
import { registerFocusWebhookRoutes } from './routes/focus-webhook.js'
import { registerWhatsAppWebhookRoutes } from './routes/whatsapp-webhook.js'
import { registerBaixasRoutes } from './routes/baixas.js'
import { registerCobrancasRoutes } from './routes/cobrancas.js'
import { registerContasRoutes } from './routes/contas.js'
import { registerComprasRoutes } from './routes/compras.js'
import { registerOrcamentosRoutes } from './routes/orcamentos.js'
import { registerCrmRoutes } from './routes/crm.js'
import { registerEmissaoRoutes, registerFiscalRoutes } from './routes/fiscal.js'
import { registerNfseRoutes } from './routes/nfse.js'
import { registerEstoqueRoutes } from './routes/estoque.js'
import { registerRelatoriosRoutes } from './routes/relatorios.js'
import { registerAuditoriaRoutes } from './routes/auditoria.js'
import { registerPrivacidadeRoutes } from './routes/privacidade.js'
import { registerSuporteRoutes } from './routes/suporte.js'
import { registerArquivosRoutes } from './routes/arquivos.js'
import { registerAssinaturaRoutes } from './routes/assinatura.js'
import { registerSaleRoutes } from './routes/sales.js'
import { registerAgentRoutes } from './routes/agent.js'
import { registerClosedAccountRoutes } from './routes/closed-accounts.js'
import { registerUsageEventRoutes } from './routes/usage-events.js'
import { montarStudio } from './studio.js'
import { motivoDoErro } from '@na-regua/contracts'
import { FLUSH_TIMEOUT_MS, reportCrashes, withTeamAlerts } from '@na-regua/observability/node'

import { criarTaxaDeErros } from './sinais.js'

// RNF-058: log estruturado (JSON) com requestId, companyId e userId.
const app = Fastify({
  logger: buildLoggerOptions(env.LOG_LEVEL),
  /* Reaproveita o x-request-id de quem chamou, para a operacao ser seguivel
     entre servicos. Ver plugins/logging.ts sobre por que ele e sanitizado. */
  genReqId: generateRequestId,
})

registerLogging(app)

/* Spec 014. Antes das rotas, para nenhuma nascer sem ter a quem relatar. */
const sentry = await buildErrorReporting()
const teamAlerts = buildTeamAlerts(sentry, (level, message, fields) =>
  app.log[level](fields, message),
)
const errorReporting = withTeamAlerts(sentry, teamAlerts)
registerErrorReporting(app, errorReporting.reporter)
reportCrashes(errorReporting, (erro) => app.log.fatal({ err: erro }, 'a api caiu'))
if (sentry.offReason !== undefined) {
  /* Sem chave e o esperado fora do servidor; chave que nao liga e aviso. */
  const nivel = env.SENTRY_DSN === undefined ? 'info' : 'warn'
  app.log[nivel]({ motivo: sentry.offReason }, 'envio de erros desligado')
}
if (teamAlerts.offReason !== undefined) {
  const nivel = env.DISCORD_ALERTS_WEBHOOK_URL === undefined ? 'info' : 'warn'
  app.log[nivel]({ motivo: teamAlerts.offReason }, 'alertas no Discord desligados')
}

/* NR-407. Antes das rotas e da sessao: o tempo comeca quando o pedido chega. */
const performanceMonitor = await buildPerformanceMonitor((message, fields) =>
  app.log.warn(fields, message),
)
registerPerformance(app, performanceMonitor)
if (performanceMonitor.tracesOffReason !== undefined) {
  const nivel = env.SENTRY_DSN === undefined ? 'info' : 'warn'
  app.log[nivel]({ motivo: performanceMonitor.tracesOffReason }, 'tracos desligados')
}

/* NR-412. Desligado e o normal; ligado e sem conseguir enviar e aviso. */
const usageEvents = await buildUsageEvents((message, fields) => app.log.warn(fields, message))
if (usageEvents.offReason !== undefined) {
  app.log[env.USAGE_EVENTS_ENABLED ? 'warn' : 'info'](
    { motivo: usageEvents.offReason },
    'eventos de uso desligados',
  )
}

/* Antes de qualquer rota: erro de rota nao registrada tambem passa por aqui. */
registerErrorHandler(app)

/**
 * Saude da aplicacao e das dependencias.
 * Responde 200 so quando TODAS estao saudaveis — health check que sempre
 * responde 200 nao serve para nada.
 */
const taxaDeErros = criarTaxaDeErros()
registerErrorRate(app, taxaDeErros, teamAlerts.highErrorRate)

app.get('/health', async (_request, reply) => {
  const [database, redis] = await Promise.all([checkDatabase(), checkRedis()])
  const ok = database.ok && redis.ok
  /* So com o Redis de pe: sem ele a leitura das filas ficaria pendurada. */
  const sinais = redis.ok ? await lerSinaisDasFilas() : null

  return reply.code(ok ? 200 : 503).send({
    status: ok ? 'ok' : 'degraded',
    uptimeSeconds: Math.round(process.uptime()),
    checks: { database, redis },
    /*
     * Como o e-mail sai — achado do QA. `log` = nada e enviado, so escrito
     * no log. Nao derruba a saude (o resto funciona), mas fica a vista de
     * quem abre o /health em vez de so no log do servidor.
     */
    email: modoDoEmail(),
    /* O que o vigia de fora le (RNF-061, NR-269). Nao muda o codigo HTTP: o
       deploy usa ele para decidir se a versao subiu, e fila atrasada nao e
       motivo para reverter codigo. */
    worker: sinais?.worker ?? 'desconhecido',
    filas: sinais?.filas ?? 'desconhecido',
    erros: taxaDeErros.ler(),
  })
})

/** Liveness: o processo esta de pe? Nao toca em dependencia externa. */
app.get('/health/live', async () => ({ status: 'ok' }))

/**
 * Rotas, numa funcao assincrona porque o limitador e um plugin do Fastify e
 * plugin se registra com `await`.
 *
 * A ORDEM importa e nao e estetica:
 *
 * 1. o limitador precisa existir antes de qualquer rota que o declare
 *    (`config.rateLimit` numa rota sem o plugin registrado nao limita nada, e
 *    falha em silencio — que e o pior jeito de um controle de seguranca falhar);
 * 2. a sessao e um hook `onRequest`, e popula `request.principal` para todas.
 */
async function registrarRotas(): Promise<void> {
  /* `getRedis()` para o limite valer para a frota, e nao por processo — com
     duas instancias e contador em memoria, o teto real dobra sem ninguem ver. */
  await registerRateLimit(app, getRedis())

  const authDeps = buildAuthDeps()
  /* Loja restrita so le — RF-117: a sessao le a situacao nas escritas. */
  registerSession(app, authDeps.sessions, buildSituacaoDaAssinatura())
  registerAuthRoutes(app, authDeps)
  registerAdminRoutes(app, authDeps)
  registerPartnersRoutes(app, authDeps)
  /* Reaceite dos documentos legais (RF-03). `authDeps` ja tem `legalConsents`. */
  registerLegalRoutes(app, authDeps)

  /* `buildSaleDeps()` abre a conexao, entao e chamada aqui e nao no topo do
     modulo — ver o comentario em composition.ts. */
  registerSaleRoutes(app, buildSaleDeps())
  registerAgendaRoutes(app, buildAgendaDeps())
  registerCadastroRoutes(app, buildCadastroDeps())
  registerConnectionsRoutes(app, buildConnectionsDeps())
  registerContasRoutes(app, buildContasDeps())
  registerCobrancasRoutes(app, buildCobrancasDeps())
  registerBaixasRoutes(app, buildBaixasDeps())
  registerConciliacaoRoutes(app, buildConciliacaoDeps())
  registerContabilidadeRoutes(app, buildContabilidadeDeps())
  registerConsultasRoutes(app, buildConsultasDeps())
  registerCustosFixosRoutes(app, buildCustosFixosDeps())
  registerCustosVariaveisRoutes(app, buildCustosVariaveisDeps())
  registerContasBancariasRoutes(app, buildContasBancariasDeps())
  registerCadastroDeFornecedoresRoutes(app, buildCadastroDeFornecedoresDeps())
  registerTaxasDeRecebimentoRoutes(app, buildTaxasDeRecebimentoDeps())
  registerCaixaRoutes(app, buildCaixaDeps())
  registerWaitlistRoutes(app, buildWaitlistDeps())
  /* Sem sessao e sem limitador: quem chama e o provedor, e um 429 aqui faria
     ele pausar a fila de avisos — e fila pausada e loja que nao destrava. */
  registerWebhookRoutes(app, buildWebhookDeps())
  registerFocusWebhookRoutes(app, buildFocusWebhookDeps())
  registerRelatoriosRoutes(app, buildRelatoriosDeps())
  registerAuditoriaRoutes(app, buildAuditoriaDeps())
  registerEstoqueRoutes(app, buildEstoqueDeps())
  registerComprasRoutes(app, buildComprasDeps())
  registerOrcamentosRoutes(app, buildOrcamentosDeps())
  registerSuporteRoutes(app, buildSuporteDeps())
  registerArquivosRoutes(app, buildArquivosDeps())
  registerAssinaturaRoutes(app, buildAssinaturaDeps())
  registerCrmRoutes(app, buildCrmDeps())
  registerPrivacidadeRoutes(app, buildPrivacidadeDeps())
  registerEmissaoRoutes(app, buildEmissaoDeps())
  registerNfseRoutes(app, buildNfseDeps())
  registerUsageEventRoutes(app, buildUsageEventsDeps(usageEvents))
  registerClosedAccountRoutes(
    app,
    buildClosedAccountsDeps(usageEvents, (message, fields) => app.log.warn(fields, message)),
  )

  /*
   * Assistente sem runtime utilizavel desliga a ROTA, e nao a api — mesmo
   * criterio da emissao fiscal logo abaixo. O aviso no log e o que faz alguem
   * notar antes do lojista.
   */
  const motivoDoAgente = motivoDoAgenteIndisponivel()
  if (motivoDoAgente !== undefined) {
    app.log.warn({ motivo: motivoDoAgente }, `assistente desligado — ${motivoDoAgente}`)
  }
  const agentDeps = await buildAgentDeps(undefined, (failure) => reportToolFailure(app, failure))
  registerAgentRoutes(app, agentDeps, motivoDoAgente)
  const whatsappDeps = buildWhatsAppWebhookDeps(agentDeps)
  registerWhatsAppWebhookRoutes(app, whatsappDeps)
  /* O Studio tem porteiro proprio (FR-001b): o assistente do lojista, na web
     e no WhatsApp, nao depende dele. */
  await montarStudio(app, {
    motivo: motivoDoStudioIndisponivel(),
    runtime: agentDeps?.runtime ?? null,
    directory: agentDeps?.studioDirectory ?? null,
  })

  /*
   * A falta da chave de cifragem NAO impede a api de subir: ela desliga uma
   * tela, e derrubar o processo inteiro por isso seria trocar um recurso
   * ausente por indisponibilidade total. O aviso no log e o que faz alguem
   * notar antes do lojista.
   */
  try {
    registerFiscalRoutes(app, buildFiscalDeps())
  } catch (erro) {
    app.log.warn(
      { motivo: (erro as Error).message },
      'configuracao de emissao fiscal desligada — ver SECRETS_KEY',
    )
    registerFiscalRoutes(app, null)
  }
}

/** O processo vai encerrar: sem esperar, o erro morreria com ele. */
async function relatarQueda(erro: unknown): Promise<void> {
  errorReporting.reporter.report(erro, { level: 'fatal' })
  await errorReporting.reporter.flush(FLUSH_TIMEOUT_MS)
}

async function main(): Promise<void> {
  /*
   * Antes de abrir a porta: a conexao desta api esta MESMO sujeita a RLS?
   *
   * Um papel superusuario ou com BYPASSRLS ignora a politica e faz toda
   * consulta devolver as linhas de todas as lojas, sem erro nenhum. Aconteceu
   * num ambiente real e so a CI notou. Subir assim e pior que nao subir.
   */
  /* Antes de tudo: autenticacao de desenvolvimento nao sobe em producao.
     Sincrono e sem I/O, entao vem antes ate da checagem de isolamento. */
  assertAuthUsavelEmProducao()

  /* NR-253: link de e-mail para `localhost` em producao avisa, nao derruba. */
  const avisoDaWeb = avisoDoEnderecoDaWeb()
  if (avisoDaWeb !== undefined)
    app.log.warn({ motivo: avisoDaWeb }, 'endereco da web invalido para e-mail')

  await registrarRotas()

  const isolamento = await checkIsolation()

  if (isolamento.status === 'bypassed') {
    app.log.fatal(isolamento.reason)
    await relatarQueda(new Error(isolamento.reason))
    await shutdown()
    process.exit(1)
  }

  if (isolamento.status === 'unknown') {
    /* Banco fora do ar e indisponibilidade, nao falha de seguranca: `/health`
       ja responde 503 e o orquestrador ja sabe. Recusar subir aqui deixaria
       nem o `/health/live` de pe. */
    app.log.warn(
      { motivo: isolamento.reason },
      'nao foi possivel verificar o isolamento entre empresas na subida',
    )
  } else {
    app.log.info({ papel: isolamento.role }, 'isolamento entre empresas em vigor')
  }

  try {
    await app.listen({ port: env.API_PORT, host: '0.0.0.0' })
    app.log.info(`api ouvindo em http://localhost:${env.API_PORT} — saude em /health`)
  } catch (error) {
    app.log.error(error)
    await relatarQueda(error)
    process.exit(1)
  }
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void (async () => {
      app.log.info(`${signal} recebido, encerrando`)
      await app.close()
      /* Antes do `shutdown`, que fecha o Redis onde o tempo de resposta e gravado. */
      await Promise.all([
        performanceMonitor.close(FLUSH_TIMEOUT_MS),
        usageEvents.close(FLUSH_TIMEOUT_MS),
      ])
      await shutdown()
      await errorReporting.reporter.flush(FLUSH_TIMEOUT_MS)
      process.exit(0)
    })()
  })
}

/**
 * `main()` com `catch`, e nao `void main()`.
 *
 * Sem ele, qualquer falha na subida virava uma rejeicao nao tratada: o Node
 * imprimia a excecao crua e encerrava, sem passar pelo logger e sem dizer o que
 * o processo estava tentando fazer. Quem instalava via um `AggregateError
 * ECONNREFUSED` de dez linhas e nenhuma pista de que faltava subir a infra.
 *
 * O log estruturado aqui e o que transforma "morreu" em "morreu por isto".
 */
main().catch(async (erro: unknown) => {
  app.log.fatal({ motivo: motivoDoErro(erro) }, 'a api nao conseguiu subir')
  await relatarQueda(erro)
  process.exit(1)
})
