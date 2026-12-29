import type { SessionOutput, SignupInput } from '@na-regua/contracts'
import { PLANO_DE_CONTAS_PADRAO } from '../accounting/default-chart.js'
import { AppError } from '../app-error.js'
import { recordLegalAcceptance, type OrigemDoAceite } from '../legal/legal-consent.js'
import type { ChartOfAccountsRepository } from '../ports/chart-of-accounts.js'
import type { CouponRepository } from '../ports/coupon-repository.js'
import type { IdentityRegistrar, SessionIssuer, UserDirectory } from '../ports/identity.js'
import type { LegalConsentRepository } from '../ports/legal-consent-repository.js'
import type {
  PartnerApplicantNotice,
  PartnerApplicationAlert,
  PartnerApplicationRepository,
} from '../ports/partner-application-repository.js'
import type { CompanyRepository } from '../ports/registration-repositories.js'
import type { UsageRecorder } from '../ports/usage-events.js'
import { checkCoupon } from '../subscriptions/preview-coupon.js'
import { startTrial, type StartTrialDeps } from '../subscriptions/start-trial.js'
import {
  donoDoCelular,
  MSG_CELULAR_EM_USO,
  MSG_CNPJ_EM_USO,
  MSG_CONTA_JA_EXISTE,
  MSG_EMAIL_EM_USO,
} from './phone-variants.js'

/**
 * Cadastro de conta — NR-014, RF-001, RF-002.
 *
 * O primeiro acesso ao sistema: cria a pessoa, a loja e o vinculo entre as
 * duas, e devolve a sessao ja aberta.
 *
 * ## Por que uma chamada so
 *
 * Sao tres escritas, e separa-las em telas diferentes criaria estados que nao
 * servem para nada: pessoa sem loja nao consegue fazer nada, e loja sem dono
 * nao tem quem a conserte. Numa chamada, o desfecho e "entrou" ou "nao entrou".
 *
 * ## O que este caso de uso NAO faz
 *
 * Nao guarda senha. O segredo vai para o provedor de identidade (ADR-0002) e o
 * nosso banco guarda apenas o `subject` que ele devolve. Com um provedor
 * alugado de verdade, este caso de uso perde o passo do registro e passa a
 * receber uma pessoa que ele ja autenticou — o resto continua igual.
 *
 * ## A ordem importa, e nao e arbitraria
 *
 * 1. **CNPJ primeiro.** Recusar antes de criar qualquer coisa; recusar depois
 *    deixaria a credencial no provedor sem loja nenhuma deste lado.
 * 2. **Credencial antes da loja.** E a unica escrita em sistema de TERCEIRO. Se
 *    ela falhar, nada nosso foi criado; se fosse por ultimo, a loja existiria e
 *    a pessoa nao conseguiria entrar — exatamente o defeito que este caso de
 *    uso nasceu para corrigir.
 * 3. Empresa, usuario com acesso, e o plano de contas padrao.
 */

export type SignupDeps = {
  readonly companies: CompanyRepository
  readonly users: UserDirectory
  readonly accounts: ChartOfAccountsRepository
  readonly registrar: IdentityRegistrar
  readonly sessions: SessionIssuer
  /** Candidatura de Parceiro — NR-115, ADR-0013. So chamada quando `account.type === 'parceiro'`. */
  readonly partners: PartnerApplicationRepository
  /** Avisa quem aprova que chegou candidatura — NR-114. Opcional: sem ele, so a fila do painel. */
  readonly partnerAlert?: PartnerApplicationAlert
  /** Confirma a candidatura a quem se candidatou — achado do QA. Opcional como o aviso. */
  readonly applicantNotice?: PartnerApplicantNotice
  /** Prova de aceite dos Termos e da Politica — RF-02, LGPD art. 8 §1. */
  readonly legalConsents: LegalConsentRepository
  /** Cupom de quem indicou — RF-114. So chamada quando vem `referralCode`. */
  readonly coupons: CouponRepository
  /** Periodo de teste — RF-110. Sem os prazos (QST-002) configurados, nao vem. */
  readonly assinatura?: StartTrialDeps
  /** Conta o que aconteceu, depois de gravado — FR-030. Sem ela, nada e medido. */
  readonly usage?: UsageRecorder | undefined
}

/** Quanto tempo a sessao do cadastro vale. Igual a do login. */
const DURACAO_DA_SESSAO_HORAS = 12

export async function signup(
  deps: SignupDeps,
  input: SignupInput,
  agora: Date,
  /**
   * De onde veio o aceite — RF-02. Vem da REQUISICAO, e nunca do corpo que o
   * cliente mandou: IP que o proprio interessado informa nao prova nada.
   */
  origemDoAceite: OrigemDoAceite = {},
): Promise<SessionOutput> {
  /*
   * RF-002: CNPJ repetido e recusado "sem revelar dados da empresa existente".
   * A mensagem fala do que fazer, e nao de quem ja tem o cadastro.
   *
   * Com o e-mail tambem repetido, o caso comum e a resposta do cadastro perdida
   * no caminho: a pessoa tenta de novo, e "peça acesso a quem administra" manda
   * ela falar consigo mesma (TRI-013). Nao diz que um e do outro: cada recusa ja
   * sairia sozinha.
   */
  const [isCnpjTaken, emailOwner] = await Promise.all([
    deps.companies.cnpjTaken(input.cnpj),
    deps.users.findByEmail(input.email),
  ])
  if (isCnpjTaken) {
    const message = emailOwner === undefined ? MSG_CNPJ_EM_USO : MSG_CONTA_JA_EXISTE
    throw AppError.conflict(message, [{ path: 'cnpj', message }])
  }

  /*
   * E-mail conferido no NOSSO cadastro antes da credencial — achado do QA.
   * O provedor tambem recusa e-mail repetido (abaixo), mas so depois de o
   * CNPJ e o celular passarem; conferir aqui da a mesma resposta na mesma
   * ordem que a tela ve ao sair do campo.
   */
  if (emailOwner !== undefined) {
    throw AppError.conflict(MSG_EMAIL_EM_USO, [{ path: 'email', message: MSG_EMAIL_EM_USO }])
  }

  /*
   * Telefone e nome de cupom tambem sao recusados ANTES de criar qualquer
   * coisa, pelo mesmo motivo do CNPJ. Depois da credencial, cada passo grava
   * sozinho: um telefone repetido estourava o indice unico de `users` (500) e
   * um cupom repetido so era pego na candidatura — nos dois casos a tela dizia
   * "erro" e o banco guardava meia conta. Na nova tentativa, o e-mail ja
   * estava "em uso", e a pessoa ficava presa fora do cadastro.
   *
   * O celular e obrigatorio e vale nos dois formatos (oito ou nove digitos):
   * o mesmo numero escrito do jeito antigo nao abre segunda conta.
   */
  if ((await donoDoCelular(deps.users, input.phone)) !== undefined) {
    throw AppError.conflict(MSG_CELULAR_EM_USO, [{ path: 'phone', message: MSG_CELULAR_EM_USO }])
  }

  if (
    input.account?.type === 'parceiro' &&
    input.account.couponCode !== undefined &&
    (await deps.partners.couponCodeTaken(input.account.couponCode))
  ) {
    throw AppError.conflict('Este nome de cupom já está em uso. Escolha outro.')
  }

  /*
   * Cupom de indicacao — RF-114, RF-115. Conferido ANTES da credencial, pelo
   * mesmo motivo do CNPJ: recusar depois deixaria meia conta. E recusa com o
   * motivo exato, no campo, para a pessoa corrigir ou apagar o cupom.
   */
  if (input.referralCode !== undefined) {
    const cupom = await checkCoupon(deps, { code: input.referralCode })
    if (cupom.status === 'rejected') {
      throw AppError.validation(cupom.rejection.message, [
        { path: 'referralCode', message: cupom.rejection.message },
      ])
    }
  }

  const identidade = await deps.registrar.register(
    { identifier: input.email, secret: input.secret },
    { email: input.email, phone: input.phone },
  )

  /* `undefined` e "este e-mail ja tem credencial" no provedor — conta antiga
     sem linha nossa, ou corrida com outro cadastro. Mesma recusa do e-mail. */
  if (identidade === undefined) {
    throw AppError.conflict(MSG_EMAIL_EM_USO, [{ path: 'email', message: MSG_EMAIL_EM_USO }])
  }

  const empresa = await deps.companies.create({
    legalName: input.legalName,
    tradeName: input.legalName,
    cnpj: input.cnpj,
    email: input.email,
    phone: input.phone,
    createdAt: agora,
  })

  /* `owner`: quem cadastra a loja e dono dela. Papel menor deixaria a empresa
     sem ninguem que possa convidar o segundo usuario. */
  const usuario = await deps.users.createUserWithAccess({
    companyId: empresa.id,
    name: input.name,
    email: input.email,
    phone: input.phone,
    role: 'owner',
    createdAt: agora,
  })

  /*
   * O plano de contas padrao — RF-081.
   *
   * Fora de transacao com o resto, como no `registerCompany`: se falhar, a
   * conta existe e o plano fica vazio, o que e visivel e recuperavel a mao.
   * Perder o cadastro inteiro por causa do plano seria pior.
   */
  await deps.accounts.insertDefaults(empresa.id, PLANO_DE_CONTAS_PADRAO, usuario.id, agora)

  /*
   * O periodo de teste — RF-110, NR-063. O mesmo passo do `registerCompany`,
   * que so cobria a empresa criada pela tela de Empresas: a loja que nascia
   * AQUI, no cadastro, ficava sem assinatura nenhuma — e, com a cobranca
   * ligada, de graca para sempre. Fora de transacao pelo mesmo motivo do plano
   * de contas, e idempotente: repetir nao renova o teste.
   */
  if (deps.assinatura !== undefined) {
    await startTrial(deps.assinatura, { companyId: empresa.id, criadaEm: agora })
  }

  /*
   * A prova do aceite — RF-02, LGPD art. 8 §1.
   *
   * Que a pessoa aceitou ja esta garantido pelo contrato (`acceptedLegalTerms`
   * e `literal(true)`); o que se escreve aqui e a PROVA: qual versao, quando,
   * de onde. Antes disto o aceite era so um checkbox que morria no navegador.
   *
   * Fora da transacao do resto, como o plano de contas — e aqui isso custa
   * menos que parece: se falhar, `pendingLegalAcceptance` vai encontrar o
   * documento como pendente no proximo acesso e pedir o aceite de novo. A
   * falha se conserta sozinha pelo mesmo caminho do reaceite de versao nova.
   */
  await recordLegalAcceptance(deps, usuario.id, origemDoAceite)

  /*
   * Candidatura de Parceiro — NR-115, ADR-0013.
   *
   * Tambem fora da transacao do resto, mesmo raciocinio do plano de contas:
   * se falhar aqui, a conta ja existe e funciona como lojista normalmente —
   * a pessoa so precisa se candidatar de novo depois, o que e recuperavel.
   * Perder o cadastro inteiro por causa da candidatura seria pior.
   */
  if (input.account?.type === 'parceiro') {
    const candidatura = await deps.partners.submit({
      ownerUserId: usuario.id,
      ownerCompanyId: empresa.id,
      pixKey: input.account.pixKey,
      pixKeyType: input.account.pixKeyType,
      message: input.account.message,
      couponCode: input.account.couponCode,
    })

    /* O aviso nunca derruba o cadastro: a candidatura ja esta na fila do
       painel, e um e-mail que nao saiu nao pode custar a conta da pessoa. */
    await deps.partnerAlert
      ?.candidaturaRecebida({
        companyName: input.legalName,
        email: input.email,
        couponCode: input.account.couponCode ?? null,
        message: input.account.message,
      })
      .catch(() => undefined)

    /* E a quem se candidatou: "recebemos, vamos analisar" — achado do QA. */
    await deps.applicantNotice
      ?.recebida({
        companyName: input.legalName,
        email: input.email,
        couponCode: candidatura.couponCode,
      })
      .catch(() => undefined)
  }

  /*
   * O vinculo indicador -> indicado — RF-114, ADR-0013.
   *
   * Fora da transacao, como a candidatura: se falhar aqui (alguem levou a
   * ultima cota entre a conferencia e agora), a conta existe e funciona — so
   * sem a indicacao. Derrubar o cadastro por isso trocaria um desconto
   * perdido por um cliente perdido.
   */
  if (input.referralCode !== undefined) {
    await deps.coupons
      .recordRedemption(input.referralCode.trim(), empresa.id)
      .catch(() => undefined)
  }

  const expiraEm = new Date(agora.getTime() + DURACAO_DA_SESSAO_HORAS * 3_600_000)
  const token = await deps.sessions.issue(
    { userId: usuario.id, companyId: empresa.id, role: 'owner' },
    expiraEm,
  )

  deps.usage?.record({ companyId: empresa.id, userId: usuario.id, now: agora }, 'signup_completed')

  /*
   * Devolve a sessao ABERTA, e nao "cadastrado com sucesso".
   *
   * Quem acabou de cadastrar quer usar o sistema, e mandar para a tela de login
   * digitar de novo o que digitou ha dois segundos e trocar uma tela por duas.
   * A empresa ja vem ativa porque so existe uma — nao ha o que escolher.
   */
  return {
    token,
    expiresAt: expiraEm.toISOString(),
    userId: usuario.id,
    userName: usuario.name,
    memberships: [{ companyId: empresa.id, companyName: empresa.tradeName, role: 'owner' }],
    activeCompanyId: empresa.id,
    isPlatformAdmin: false,
  }
}
