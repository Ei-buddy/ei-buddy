import {
  auditQueryInputSchema,
  enterCompanyInputSchema,
  grantPlatformAdminInputSchema,
  platformMetricsQuerySchema,
  platformUserQuerySchema,
  resolveFailedJobsInputSchema,
  supportInboxQuerySchema,
  supportReplyInputSchema,
  testCompanyInputSchema,
  testEmailInputSchema,
  usageMeasurementSchema,
} from '@na-regua/contracts'
import {
  AppError,
  closeSupportTicket,
  enterCompany,
  getSupportInboxTicket,
  openSupportAttachment,
  listSupportInbox,
  replyAsSupport,
  exitCompany,
  grantPlatformAdmin,
  revokePlatformAdmin,
  listPlatformAdmins,
  listPlatformCompanies,
  listPlatformUsers,
  listPlatformAuditActors,
  listPlatformAuditTrail,
  listFailedJobs,
  markTestCompany,
  readPlatformMetrics,
  readUsageMeasurement,
  resolveFailedJobs,
  sendTestEmail,
  setUsageMeasurement,
  type FileStorage,
  type EmailTester,
  type IdentityRegistrar,
  type MetricsSettings,
  type PlatformAdminAccess,
  type PlatformAuditQueries,
  type PlatformMetrics,
  type PlatformQueues,
  type SessionClaims,
  type SessionIssuer,
  type SupportInbox,
  type UsageMeasurementSwitch,
  type UserDirectory,
} from '@na-regua/core'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { lerToken } from '../plugins/session.js'
import { validate } from '../plugins/validate.js'
import { enviarConteudo } from './arquivos.js'

/**
 * Rotas do Super Admin — ADR-0007, RF-131.
 *
 * Nenhuma exige `requireContext`: entrar/sair/listar empresas acontece ANTES
 * ou DEPOIS de haver empresa ativa, e uma sessao de Super Admin pode nao ter
 * nenhuma no momento em que pede a lista. O que toda rota aqui exige e
 * `request.sessionClaims` — a mesma exigencia de `/auth/select-company`.
 */

export type AdminRouteDeps = {
  readonly platformAdmin: PlatformAdminAccess
  readonly sessions: SessionIssuer
  readonly users: UserDirectory
  readonly registrar: IdentityRegistrar
  /** Envio de teste com o motivo da falha — achado do QA. */
  readonly emailTester: EmailTester
  /** Os chamados de todas as lojas — NR-215. */
  readonly supportInbox: SupportInbox
  /** O conteudo dos anexos dos chamados — NR-285. */
  readonly storage: FileStorage
  /** A trilha de auditoria de todas as lojas — NR-251, DEC-033. */
  readonly platformAudit: PlatformAuditQueries
  /** As filas do worker e o que falhou nelas — RNF-062, NR-275. */
  readonly queues: PlatformQueues
  /** M1 a M7, funil e marca de loja de teste — NR-410. */
  readonly platformMetrics: PlatformMetrics
  readonly metricsSettings: MetricsSettings
  /** O pedido da loja para nao ser medida — NR-412. */
  readonly usageMeasurementSwitch: UsageMeasurementSwitch
}

export function sessaoOuFalha(request: FastifyRequest): SessionClaims {
  const claims = request.sessionClaims
  if (claims === undefined) {
    throw AppError.unauthorized('Entre na sua conta para continuar.')
  }
  return claims
}

export function registerAdminRoutes(app: FastifyInstance, deps: AdminRouteDeps): void {
  const usoDeps = {
    access: deps.platformAdmin,
    sessions: deps.sessions,
    users: deps.users,
    registrar: deps.registrar,
  }

  /**
   * Quem tem conta na plataforma — NR-121.
   *
   * Vizinha de `/admin/super-admins` e nao a mesma rota: aquela lista quem JA
   * tem o acesso, esta lista a quem ele pode ser dado. A promocao continua
   * saindo por `POST /admin/super-admins`, que e onde a concessao fica
   * registrada com `granted_by`.
   */
  app.get('/admin/usuarios', async (request, reply) => {
    const sessao = sessaoOuFalha(request)

    const input = validate(platformUserQuerySchema, request.query ?? {})
    const pagina = await listPlatformUsers(usoDeps, sessao.userId, input)

    return reply.code(200).send(pagina)
  })

  /**
   * Envio de teste de e-mail — achado do QA ("os e-mails nao funcionam").
   *
   * Responde 200 mesmo quando o e-mail nao sai: o resultado do teste e a
   * resposta (`sent`, `mode`, `reason`), e nao um erro da rota.
   */
  app.post('/admin/email-teste', async (request, reply) => {
    const sessao = sessaoOuFalha(request)
    const input = validate(testEmailInputSchema, request.body)
    return reply.code(200).send(await sendTestEmail(deps, sessao.userId, input))
  })

  /** As filas e o que falhou nelas — RNF-062. */
  app.get('/admin/filas', async (request, reply) => {
    const sessao = sessaoOuFalha(request)
    return reply.code(200).send(await listFailedJobs(deps, sessao.userId))
  })

  /**
   * Tentar de novo ou descartar. Quem fez fica no log do servidor: e a unica
   * acao da Plataforma que mexe em trabalho de todas as lojas de uma vez.
   */
  app.post('/admin/filas', async (request, reply) => {
    const sessao = sessaoOuFalha(request)
    const input = validate(resolveFailedJobsInputSchema, request.body)
    const r = await resolveFailedJobs(deps, sessao.userId, input)
    request.log.info(
      { userId: sessao.userId, acao: input.action, pedidos: input.jobs.length, ...r },
      'fila de descarte: pedidos resolvidos pelo Super Admin',
    )
    return reply.code(200).send(r)
  })

  /**
   * Toda empresa cadastrada — a visao geral do Super Admin.
   */
  app.get('/admin/empresas', async (request, reply) => {
    const sessao = sessaoOuFalha(request)
    const empresas = await listPlatformCompanies(usoDeps, sessao.userId)
    return reply.code(200).send({ companies: empresas })
  })

  /**
   * Entrar numa empresa — RF-131.
   *
   * Devolve a sessao no MESMO formato de `/auth/select-company`: o token nao
   * muda, so o que ele significa. O corpo confirma `activeCompanyId` para o
   * cliente atualizar a tela sem precisar de outra chamada.
   */
  app.post('/admin/entrar', async (request, reply) => {
    const sessao = sessaoOuFalha(request)
    const input = validate(enterCompanyInputSchema, request.body)
    const token = lerToken(request)
    if (token === undefined) throw AppError.unauthorized('Entre na sua conta para continuar.')

    const claims = await enterCompany(usoDeps, sessao, token, input)

    return reply.code(200).send({
      activeCompanyId: claims.companyId,
      role: claims.companyId === null ? null : claims.role,
    })
  })

  /** Sai do modo Super Admin — devolve a sessao ao estado sem empresa. */
  app.post('/admin/sair', async (request, reply) => {
    sessaoOuFalha(request)
    const token = lerToken(request)
    if (token === undefined) throw AppError.unauthorized('Entre na sua conta para continuar.')

    const claims = await exitCompany(usoDeps, token)

    return reply.code(200).send({ activeCompanyId: claims.companyId })
  })

  /** Quem e Super Admin hoje. */
  app.get('/admin/super-admins', async (request, reply) => {
    const sessao = sessaoOuFalha(request)
    const admins = await listPlatformAdmins(usoDeps, sessao.userId)
    return reply.code(200).send({ admins })
  })

  /**
   * Concede Super Admin — a alguem que ja tem conta, ou a alguem novo.
   *
   * 201 quando cria conta nova (o corpo traz `temporaryPassword`, UMA vez);
   * 200 quando so concedeu a capacidade a quem ja existia.
   */
  app.post('/admin/super-admins', async (request, reply) => {
    const sessao = sessaoOuFalha(request)
    const input = validate(grantPlatformAdminInputSchema, request.body)

    const resultado = await grantPlatformAdmin(usoDeps, sessao.userId, input)

    return reply.code(resultado.created ? 201 : 200).send(resultado)
  })

  /**
   * Tira o acesso de Super Admin — ADR-0007.
   *
   * `DELETE` e nao `POST /revogar`: e a remocao de um recurso que o `GET`
   * acima lista, e o verbo ja diz o que faz. A linha no banco nao some (ganha
   * `revoked_by`/`revoked_at`) — quem teve o maior privilegio do sistema e
   * quando o perdeu e o que a auditoria precisa depois.
   */
  app.delete('/admin/super-admins/:userId', async (request, reply) => {
    const sessao = sessaoOuFalha(request)
    const { userId } = request.params as { userId: string }

    await revokePlatformAdmin(usoDeps, sessao.userId, userId)

    return reply.code(204).send()
  })

  /* ------------------------------------------------------------------ *
   * Chamados de todas as lojas — NR-215.
   *
   * Achado do QA: "Suporte — como enxergaremos os chamados?". A equipe
   * EiBuddy ve a fila, responde como "Suporte EiBuddy" e encerra.
   * ------------------------------------------------------------------ */
  const filaDeps = {
    access: deps.platformAdmin,
    inbox: deps.supportInbox,
    storage: deps.storage,
  }

  app.get('/admin/chamados', async (request, reply) => {
    const sessao = sessaoOuFalha(request)
    const query = validate(supportInboxQuerySchema, request.query ?? {})
    return reply.code(200).send(await listSupportInbox(filaDeps, sessao.userId, query))
  })

  app.get('/admin/chamados/:id', async (request, reply) => {
    const sessao = sessaoOuFalha(request)
    const { id } = request.params as { id: string }
    return reply.code(200).send(await getSupportInboxTicket(filaDeps, sessao.userId, id))
  })

  app.get('/admin/chamados/anexos/:id', async (request, reply) => {
    const sessao = sessaoOuFalha(request)
    const { id } = request.params as { id: string }
    return enviarConteudo(reply, await openSupportAttachment(filaDeps, sessao.userId, id))
  })

  app.post('/admin/chamados/:id/respostas', async (request, reply) => {
    const sessao = sessaoOuFalha(request)
    const { id } = request.params as { id: string }
    const input = validate(supportReplyInputSchema, request.body)
    return reply.code(201).send(await replyAsSupport(filaDeps, sessao.userId, id, input))
  })

  app.post('/admin/chamados/:id/encerrar', async (request, reply) => {
    const sessao = sessaoOuFalha(request)
    const { id } = request.params as { id: string }
    return reply.code(200).send(await closeSupportTicket(filaDeps, sessao.userId, id))
  })

  /* ------------------------------------------------------------------
   * Auditoria da plataforma — NR-251, DEC-033.
   *
   * A mesma pergunta da auditoria da loja (`/auditoria/pessoas` e
   * `/auditoria`), feita sobre TODAS as lojas, e cada registro diz em qual
   * aconteceu. A auditoria da loja continua so do dono; esta e so do Super
   * Admin, conferido no caso de uso e de novo no banco (migration 0056).
   * ------------------------------------------------------------------ */
  const auditoriaDeps = { access: deps.platformAdmin, queries: deps.platformAudit }

  app.get('/admin/auditoria/pessoas', async (request, reply) => {
    const sessao = sessaoOuFalha(request)
    return reply.code(200).send(await listPlatformAuditActors(auditoriaDeps, sessao.userId))
  })

  app.get('/admin/auditoria', async (request, reply) => {
    const sessao = sessaoOuFalha(request)
    const input = validate(auditQueryInputSchema, request.query ?? {})
    return reply.code(200).send(await listPlatformAuditTrail(auditoriaDeps, sessao.userId, input))
  })

  /** M1 a M7, o funil por loja e o custo de IA — NR-410, FR-021 a FR-025. */
  app.get('/admin/metricas', async (request, reply) => {
    const sessao = sessaoOuFalha(request)
    const query = validate(platformMetricsQuerySchema, request.query ?? {})
    return reply.code(200).send(await readPlatformMetrics(deps, sessao.userId, query, new Date()))
  })

  /** Marca (`isTest: true`) ou desmarca a loja do time. Fica na trilha dela. */
  app.put('/admin/empresas/:id/teste', async (request, reply) => {
    const sessao = sessaoOuFalha(request)
    const { id } = request.params as { id: string }
    const { isTest } = validate(testCompanyInputSchema, request.body)
    await markTestCompany(deps, sessao.userId, id, isTest)
    return reply.code(204).send()
  })

  /** Se o uso das telas desta loja e medido — NR-412, FR-032. */
  app.get('/admin/empresas/:id/medicao', async (request, reply) => {
    const sessao = sessaoOuFalha(request)
    const { id } = request.params as { id: string }
    return reply.code(200).send(await readUsageMeasurement(deps, sessao.userId, id))
  })

  /** Atende o pedido para nao ser medida (`isMeasured: false`), ou o desfaz. */
  app.put('/admin/empresas/:id/medicao', async (request, reply) => {
    const sessao = sessaoOuFalha(request)
    const { id } = request.params as { id: string }
    const { isMeasured } = validate(usageMeasurementSchema, request.body)
    await setUsageMeasurement(deps, sessao.userId, id, isMeasured)
    return reply.code(204).send()
  })
}
