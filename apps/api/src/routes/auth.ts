import {
  changeEmailInputSchema,
  changeNameInputSchema,
  changePasswordInputSchema,
  changePhoneInputSchema,
  couponCodeInputSchema,
  loginInputSchema,
  passwordResetInputSchema,
  passwordResetRequestSchema,
  selectCompanyInputSchema,
  signupAvailabilityInputSchema,
  signupInputSchema,
} from '@na-regua/contracts'
import {
  AppError,
  type AuthDeps,
  changeEmail,
  changeName,
  changePassword,
  changePhone,
  type ChangePhoneDeps,
  checkSignupAvailability,
  currentPhone,
  checkCoupon,
  type LoginMeta,
  login,
  selectCompany,
  signup,
  type SignupDeps,
  loadProfile,
  logout,
  requestPasswordReset,
  type RequestPasswordResetDeps,
  resetPassword,
  type ResetPasswordDeps,
  myAccount,
  type MyAccountDeps,
  type TestEmailDeps,
  type PlatformAuditQueries,
  type MetricsSettings,
  type UsageMeasurementSwitch,
  type PlatformMetrics,
  type PlatformQueues,
  type SupportInbox,
  type FileStorage,
} from '@na-regua/core'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { LIMITE_DE_AUTENTICACAO, LIMITE_DE_CONFERENCIA_DO_CADASTRO } from '../plugins/rate-limit.js'
import { lerToken } from '../plugins/session.js'
import { validate } from '../plugins/validate.js'

/**
 * Rotas de sessao — NR-014, RF-119, RF-120.
 *
 * As unicas rotas do sistema que NAO exigem principal: sao elas que o produzem.
 */

/**
 * O que a borda sabe e o caso de uso nao descobre sozinho.
 *
 * `origin` existe para desacelerar por origem alem de por identificador
 * (RF-120): sem ele, quem varre mil e-mails diferentes nunca bate no limite,
 * porque cada tentativa tem um identificador novo.
 *
 * Vem de `request.ip`, que o Fastify resolve. Atras de proxy isso exige
 * `trustProxy` configurado — enquanto nao estiver, o valor e o IP do proxy e a
 * desaceleracao por origem vira global. Fica registrado como limitacao real:
 * ela nao ABRE buraco, apenas desacelera demais.
 */
function meta(request: FastifyRequest, channel: 'app' | 'whatsapp' = 'app'): LoginMeta {
  return {
    requestId: request.id,
    origin: request.ip,
    channel,
    now: new Date(),
  }
}

/**
 * O cadastro precisa de MAIS que o login.
 *
 * Login so verifica e emite sessao; cadastro escreve empresa, usuario, vinculo
 * e plano de contas. Os dois vivem no mesmo arquivo porque sao a mesma porta de
 * entrada do sistema, e as dependencias somam em vez de se misturarem — assim
 * fica visivel que o cadastro toca mais coisa, e que o login continua nao
 * tocando nenhuma delas.
 */
export type AuthRouteDeps = AuthDeps &
  SignupDeps &
  Omit<RequestPasswordResetDeps, 'users'> &
  ResetPasswordDeps &
  Pick<ChangePhoneDeps, 'contacts' | 'phoneChanger'> &
  Pick<MyAccountDeps, 'editor'> &
  /* Envio de teste do Super Admin (`/admin/email-teste`) — mesma composicao. */
  Pick<TestEmailDeps, 'emailTester'> & {
    /* Fila de chamados do Super Admin (`/admin/chamados`) — NR-215, idem. */
    readonly supportInbox: SupportInbox
    /* O conteudo dos anexos dos chamados — NR-285, idem. */
    readonly storage: FileStorage
    /* Auditoria de todas as lojas (`/admin/auditoria`) — NR-251, idem. */
    readonly platformAudit: PlatformAuditQueries
    /* O que falhou nas filas do worker (`/admin/filas`) — NR-275, idem. */
    readonly queues: PlatformQueues
    /* Metricas do produto (`/admin/metricas`) — NR-410, idem. */
    readonly platformMetrics: PlatformMetrics
    readonly metricsSettings: MetricsSettings
    readonly usageMeasurementSwitch: UsageMeasurementSwitch
  }

export function registerAuthRoutes(app: FastifyInstance, deps: AuthRouteDeps): void {
  /**
   * Entrar — RF-119, RF-120.
   *
   * Devolve 200 mesmo quando a sessao ainda nao tem empresa: quem opera mais de
   * uma loja entra e **depois** escolhe (US-059). Nao e estado de erro, e o
   * corpo diz qual e a situacao em `activeCompanyId` e `memberships`.
   */
  /**
   * Cadastro de conta — NR-014, RF-001, RF-002.
   *
   * PUBLICA: nao passa por `requireContext`. Quem cadastra ainda nao tem
   * sessao nem empresa — exigir contexto aqui seria exigir que a pessoa ja
   * estivesse dentro para poder entrar.
   *
   * O limite de autenticacao vale igual: e o mesmo tipo de superficie do login,
   * e sem ele o cadastro vira um jeito de descobrir quais CNPJ ja existem.
   */
  app.post(
    '/auth/signup',
    { config: { rateLimit: LIMITE_DE_AUTENTICACAO } },
    async (request, reply) => {
      const input = validate(signupInputSchema, request.body)

      /*
       * A origem do aceite vem da REQUISICAO — RF-02, LGPD art. 8 §1.
       *
       * Nunca do corpo: IP que o proprio interessado informa nao prova nada.
       * Os dois campos sao opcionais na porta justamente porque aqui eles
       * podem faltar (proxy sem cabecalho, cliente sem user agent), e um
       * aceite sem IP continua sendo um aceite — so com prova mais fraca.
       */
      const sessao = await signup(deps, input, new Date(), {
        ip: request.ip,
        ...(request.headers['user-agent'] === undefined
          ? {}
          : { userAgent: request.headers['user-agent'] }),
      })

      /* 201: criou pessoa, loja e vinculo. E ja devolve a sessao aberta — quem
         acabou de cadastrar quer usar o sistema, nao digitar tudo de novo. */
      return reply.code(201).send(sessao)
    },
  )

  /**
   * O e-mail, o CNPJ ou o celular ja estao em uso? — achado do QA.
   *
   * PUBLICA como o cadastro: a tela pergunta na primeira etapa, ao sair do
   * campo, para a pessoa nao descobrir so no fim, depois de aceitar os termos.
   * So le; o cadastro confere de novo ao gravar.
   */
  app.post(
    '/auth/signup/disponibilidade',
    { config: { rateLimit: LIMITE_DE_CONFERENCIA_DO_CADASTRO } },
    async (request, reply) => {
      const input = validate(signupAvailabilityInputSchema, request.body)
      return reply.code(200).send(await checkSignupAvailability(deps, input))
    },
  )

  /**
   * Conferir o cupom de quem indicou — RF-114, RF-115.
   *
   * PUBLICA pelo mesmo motivo do cadastro, e com o mesmo limite apertado: sem
   * ele, a rota vira um jeito de varrer quais codigos existem. A tela so
   * chama depois de a pessoa parar de digitar.
   */
  app.get<{ Params: { codigo: string } }>(
    '/cupons/:codigo',
    { config: { rateLimit: LIMITE_DE_AUTENTICACAO } },
    async (request) => {
      const codigo = validate(couponCodeInputSchema, request.params.codigo)
      return checkCoupon(deps, { code: codigo })
    },
  )

  /**
   * Pedir o link de redefinir senha — NR-014, RF-119.
   *
   * Responde 204 SEMPRE, com ou sem conta: a resposta nao pode dizer se o
   * e-mail tem cadastro (RF-120). Limite de autenticacao, para nao virar
   * disparador de e-mail na caixa de quem nao pediu.
   */
  app.post(
    '/auth/recuperar-senha',
    { config: { rateLimit: LIMITE_DE_AUTENTICACAO } },
    async (request, reply) => {
      const input = validate(passwordResetRequestSchema, request.body)
      const resultado = await requestPasswordReset(deps, input, new Date())
      /* So o resultado, nunca o endereco: e o que diz por que "pedi e nao
         chegou" (NR-250). A resposta continua igual nos tres casos (RF-120). */
      request.log.info({ resultado }, 'pedido de redefinicao de senha')
      return reply.code(204).send()
    },
  )

  /** Trocar a senha pelo link — NR-014. Encerra as sessoes abertas da pessoa. */
  app.post(
    '/auth/redefinir-senha',
    { config: { rateLimit: LIMITE_DE_AUTENTICACAO } },
    async (request, reply) => {
      const input = validate(passwordResetInputSchema, request.body)
      await resetPassword(deps, input)
      return reply.code(204).send()
    },
  )

  app.post(
    '/auth/login',
    { config: { rateLimit: LIMITE_DE_AUTENTICACAO } },
    async (request, reply) => {
      const input = validate(loginInputSchema, request.body)

      const sessao = await login(deps, input, meta(request))

      /* Sem `Set-Cookie`: o cliente e aplicativo e SPA, guarda o token e o manda
       no `Authorization`. Cookie exigiria CSRF, e CSRF exigiria uma decisao
       sobre dominio que a DEC-009 (hospedagem) ainda nao tomou. */
      return reply.code(200).send(sessao)
    },
  )

  /**
   * Escolher a loja a operar — RF-119.
   *
   * Precisa de sessao, mas **nao** de principal: o principal so existe depois
   * que ha empresa, e e exatamente isso que esta rota produz. Por isso le
   * `request.sessionClaims` direto.
   */
  app.post(
    '/auth/select-company',
    { config: { rateLimit: LIMITE_DE_AUTENTICACAO } },
    async (request, reply) => {
      const claims = request.sessionClaims
      if (claims === undefined) {
        throw AppError.unauthorized('Entre na sua conta para continuar.')
      }

      const input = validate(selectCompanyInputSchema, request.body)

      /*
       * O token APRESENTADO vai junto, para ser revogado quando o novo sair.
       *
       * `lerToken` de novo, e nao um campo em `request`: o plugin de sessao
       * guarda os claims e nao o token, de proposito — token em objeto de
       * requisicao acaba em log de erro. Aqui ele e lido, usado e descartado.
       *
       * `!` porque chegar aqui exige `sessionClaims`, e ele so existe quando
       * havia token. O `if` acima ja garantiu.
       */
      const sessao = await selectCompany(deps, claims, input, meta(request), lerToken(request)!)

      return reply.code(200).send(sessao)
    },
  )

  /**
   * Sair — RF-119.
   *
   * `POST` e nao `DELETE`: sair grava — a linha da sessao ganha `revoked_at` e
   * a trilha ganha um evento. `DELETE` prometeria que algo deixou de existir, e
   * o que se quer e o oposto: fica registrado QUANDO a sessao terminou.
   *
   * Sempre 204, mesmo sem token. Sair nao e uma operacao que possa falhar do
   * ponto de vista de quem clicou, e responder 401 a quem tenta sair sem sessao
   * faria o cliente insistir numa tela em vez de ir para o login.
   */
  app.post('/auth/logout', async (request, reply) => {
    const claims = request.sessionClaims
    const token = lerToken(request)

    if (claims !== undefined && token !== undefined) {
      await logout(deps, claims, token, meta(request))
    }

    return reply.code(204).send()
  })

  /**
   * Quem sou eu — a tela de shell (NR-013) pergunta isso ao abrir.
   *
   * Devolve o que a sessao ja carrega, sem ida ao banco: quem precisa de dado
   * fresco chama a rota do recurso. Uma consulta aqui seria uma consulta em
   * toda abertura de tela.
   */
  /**
   * O perfil de quem esta logado — NR-013, RF-119.
   *
   * Separada de `/auth/me`, que responde so o que a sessao carrega, sem ida ao
   * banco. Esta VAI ao banco, e e por isso que sao duas: a barra do topo precisa
   * do nome da pessoa e da loja, e nome nao mora no token — se morasse, quem
   * renomeia a loja continuaria vendo o nome antigo ate a sessao expirar.
   *
   * Antes desta rota a tela mostrava "Marina Alves / Mercearia Sol Nascente"
   * fixo no codigo, para toda loja.
   */
  app.get('/auth/perfil', async (request, reply) => {
    const claims = request.sessionClaims
    if (claims === undefined) {
      throw AppError.unauthorized('Entre na sua conta para continuar.')
    }

    return reply.code(200).send(await loadProfile(deps, claims))
  })

  /**
   * O celular da pessoa logada, e a troca — RF-132, ADR-0012.
   *
   * O celular do dono e quem opera a loja pelo WhatsApp: trocar aqui tira o
   * numero antigo do canal. Pede a senha, e tem o limite de autenticacao — a
   * rota confere senha, e sem limite viraria um jeito de testar senhas.
   */
  app.get('/auth/telefone', async (request, reply) => {
    const claims = request.sessionClaims
    if (claims === undefined) throw AppError.unauthorized('Entre na sua conta para continuar.')

    return reply.code(200).send(await currentPhone(deps, claims.userId))
  })

  app.put(
    '/auth/telefone',
    { config: { rateLimit: LIMITE_DE_AUTENTICACAO } },
    async (request, reply) => {
      const claims = request.sessionClaims
      if (claims === undefined) throw AppError.unauthorized('Entre na sua conta para continuar.')

      const input = validate(changePhoneInputSchema, request.body)
      const r = await changePhone(
        deps,
        { userId: claims.userId, companyId: claims.companyId, now: new Date() },
        input,
      )
      return reply.code(200).send(r)
    },
  )

  /**
   * Meu perfil — NR-153. Nome, e-mail e senha da PESSOA logada; vale para
   * todas as lojas dela. E-mail e senha pedem a senha atual (como o celular).
   */
  app.get('/auth/conta', async (request, reply) => {
    const claims = request.sessionClaims
    if (claims === undefined) throw AppError.unauthorized('Entre na sua conta para continuar.')

    return reply.code(200).send(await myAccount(deps, { userId: claims.userId }))
  })

  app.put(
    '/auth/nome',
    { config: { rateLimit: LIMITE_DE_AUTENTICACAO } },
    async (request, reply) => {
      const claims = request.sessionClaims
      if (claims === undefined) throw AppError.unauthorized('Entre na sua conta para continuar.')

      const input = validate(changeNameInputSchema, request.body)
      return reply.code(200).send(await changeName(deps, quemTroca(claims), input))
    },
  )

  app.put(
    '/auth/email',
    { config: { rateLimit: LIMITE_DE_AUTENTICACAO } },
    async (request, reply) => {
      const claims = request.sessionClaims
      if (claims === undefined) throw AppError.unauthorized('Entre na sua conta para continuar.')

      const input = validate(changeEmailInputSchema, request.body)
      return reply.code(200).send(await changeEmail(deps, quemTroca(claims), input))
    },
  )

  app.put(
    '/auth/senha',
    { config: { rateLimit: LIMITE_DE_AUTENTICACAO } },
    async (request, reply) => {
      const claims = request.sessionClaims
      if (claims === undefined) throw AppError.unauthorized('Entre na sua conta para continuar.')

      const input = validate(changePasswordInputSchema, request.body)
      await changePassword(deps, quemTroca(claims), input)
      return reply.code(204).send()
    },
  )

  app.get('/auth/me', async (request, reply) => {
    const claims = request.sessionClaims
    if (claims === undefined) {
      throw AppError.unauthorized('Entre na sua conta para continuar.')
    }

    return reply.code(200).send({
      userId: claims.userId,
      activeCompanyId: claims.companyId,
      role: claims.companyId === null ? null : claims.role,
    })
  })
}

const quemTroca = (claims: { userId: string; companyId: string | null }) => ({
  userId: claims.userId,
  companyId: claims.companyId,
  now: new Date(),
})
