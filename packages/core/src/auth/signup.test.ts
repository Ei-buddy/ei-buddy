import { describe, expect, it } from 'vitest'
import { signupInputSchema } from '@na-regua/contracts'
import { PLANO_DE_CONTAS_PADRAO } from '../accounting/default-chart.js'
import { InMemoryChartOfAccounts } from '../accounting/fakes.js'
import { isAppError } from '../app-error.js'
import { InMemoryLegalConsentRepository } from '../legal/fakes.js'
import { InMemoryPartnerApplicationRepository } from '../partners/fakes.js'
import { InMemoryCompanyRepository } from '../registration/fakes.js'
import { InMemorySubscriptionRepository } from '../subscriptions/fakes.js'
import { InMemoryUsage } from '../usage/fakes.js'
import { FakeIdentityProvider, InMemorySessionIssuer } from './fakes.js'
import { signup } from './signup.js'

/**
 * Cadastro de conta — NR-014, RF-001, RF-002.
 *
 * O primeiro acesso ao sistema. O que se guarda aqui e a ORDEM das escritas:
 * ela e o que impede os estados que nao servem para nada — credencial sem loja,
 * loja sem dono, conta que existe e nao entra.
 */

const AGORA = new Date('2026-09-04T12:00:00.000Z')

const entrada = {
  name: 'Ana Souza',
  email: 'ana@mercearia.local',
  phone: '41999990000',
  secret: 'senha-de-teste-longa',
  legalName: 'Mercearia da Ana LTDA',
  cnpj: '11222333000181',
  /* RF-02: o contrato nao aceita cadastro sem aceite — `literal(true)`. */
  acceptedLegalTerms: true as const,
}

function cenario() {
  const companies = new InMemoryCompanyRepository()
  const accounts = new InMemoryChartOfAccounts()
  const provider = new FakeIdentityProvider()
  const sessions = new InMemorySessionIssuer()
  const partners = new InMemoryPartnerApplicationRepository()
  const legalConsents = new InMemoryLegalConsentRepository()
  const resgates: { code: string; companyId: string }[] = []
  const coupons = {
    lookup: async (code: string) =>
      code === 'INDICA10'
        ? {
            couponId: '00000000-0000-4000-8000-000000000010',
            kind: 'partner' as const,
            referrerLabel: 'Contabilidade Prisma',
            active: true,
            discountPercent: 10,
            reason: 'ok' as const,
          }
        : undefined,
    recordRedemption: async (code: string, companyId: string) => {
      resgates.push({ code, companyId })
    },
    redemptionOf: async () => undefined,
  }

  /* O diretorio nao tem falso proprio: o minimo que o caso de uso usa. */
  const criados: {
    id: string
    name: string
    companyId: string
    email: string | null
    phone: string | null
  }[] = []
  const users = {
    findByPhone: async (phone: string) => criados.find((u) => u.phone === phone),
    findByEmail: async (email: string) => criados.find((u) => u.email === email),
    createUserWithAccess: async (c: {
      companyId: string
      name: string
      email: string | null
      phone: string | null
    }) => {
      const usuario = { id: `usr-${criados.length + 1}`, name: c.name, isActive: true }
      criados.push({
        id: usuario.id,
        name: c.name,
        companyId: c.companyId,
        email: c.email,
        phone: c.phone,
      })
      return usuario
    },
  }

  return {
    deps: {
      companies,
      accounts,
      users,
      registrar: provider,
      sessions,
      partners,
      legalConsents,
      coupons,
    } as never,
    companies,
    accounts,
    provider,
    partners,
    legalConsents,
    criados,
    resgates,
  }
}

async function pegaErro(fn: () => Promise<unknown>) {
  try {
    await fn()
    return undefined
  } catch (e) {
    return e
  }
}

describe('cadastro de conta', () => {
  it('conta como cadastro concluido da loja nova, e a tentativa recusada nao conta — NR-413', async () => {
    const c = cenario()
    const usage = new InMemoryUsage()
    const deps = { ...(c.deps as object), usage } as never

    const sessao = await signup(deps, entrada, AGORA)
    await pegaErro(() => signup(deps, entrada, AGORA))

    expect(await usage.events()).toEqual([
      {
        name: 'signup_completed',
        platform: 'server',
        companyId: sessao.activeCompanyId,
        userId: c.criados[0]?.id,
        occurredAt: AGORA,
      },
    ])
  })

  it('cria pessoa, loja e vinculo, e devolve a sessao ABERTA', async () => {
    const c = cenario()

    const sessao = await signup(c.deps, entrada, AGORA)

    /* Quem acabou de cadastrar quer usar o sistema. Mandar para a tela de login
       digitar de novo o que digitou ha dois segundos e trocar uma tela por duas. */
    expect(sessao.token).not.toBe('')
    expect(sessao.activeCompanyId).not.toBeNull()
    expect(sessao.memberships).toHaveLength(1)
    expect(sessao.memberships[0]?.role).toBe('owner')
  })

  it('a credencial passa a valer — o login funciona depois', async () => {
    const c = cenario()

    await signup(c.deps, entrada, AGORA)

    /*
     * O defeito que este caso de uso nasceu para corrigir. Antes, o cadastro
     * criava tudo e a pessoa nao entrava: o provedor falso nascia sem
     * credencial nenhuma, e `verify` devolvia indefinido para todo mundo.
     */
    const identidade = await c.provider.verify({
      identifier: entrada.email,
      secret: entrada.secret,
    })
    expect(identidade).toBeDefined()
  })

  it('a loja nasce com o plano de contas padrao', async () => {
    const c = cenario()

    const sessao = await signup(c.deps, entrada, AGORA)

    /* RF-081: sem isto o lojista abre a tela de classificacao vazia e a
       resposta pratica dele e nao classificar nada. */
    expect(await c.accounts.list(sessao.activeCompanyId!)).toHaveLength(
      PLANO_DE_CONTAS_PADRAO.length,
    )
  })

  it('com os prazos configurados, a loja ja nasce em periodo de teste — NR-063', async () => {
    const c = cenario()
    const subscriptions = new InMemorySubscriptionRepository()
    const deps = {
      ...(c.deps as object),
      assinatura: {
        subscriptions,
        politica: { diasDeTeste: 16, diasDeAvisoDoFimDoTeste: 6, diasDeTolerancia: 8 },
        planoDoTeste: 'completo',
      },
    } as never

    const sessao = await signup(deps, entrada, AGORA)

    /* Sem isto a loja do cadastro ficava sem assinatura — de graca para
       sempre, com a cobranca ligada. */
    const assinatura = await subscriptions.findByCompany(sessao.activeCompanyId!)
    expect([assinatura?.status, assinatura?.planCode]).toEqual(['trial', 'completo'])
  })

  it('recusa CNPJ repetido sem revelar de quem e', async () => {
    const c = cenario()
    await signup(c.deps, entrada, AGORA)

    const erro = await pegaErro(() =>
      signup(c.deps, { ...entrada, email: 'outra@loja.local' }, AGORA),
    )

    expect(isAppError(erro) && erro.code).toBe('CONFLICT')
    /* RF-002: a mensagem fala do que fazer, e nao de quem ja tem o cadastro. */
    expect((erro as Error).message).not.toContain('Mercearia da Ana')
  })

  it('CNPJ e e-mail repetidos mandam entrar, e nao pedir acesso a si mesma — TRI-013', async () => {
    const c = cenario()
    await signup(c.deps, entrada, AGORA)

    const erro = await pegaErro(() => signup(c.deps, entrada, AGORA))

    expect(isAppError(erro) && erro.code).toBe('CONFLICT')
    expect((erro as Error).message).toMatch(/^Já existe uma conta com este CNPJ e este e-mail/)
    expect((erro as Error).message).not.toMatch(/quem administra/)
    /* A tela mostra a do campo. */
    expect(isAppError(erro) && erro.fields[0]?.message).toBe((erro as Error).message)
  })

  it('CNPJ repetido nao deixa credencial orfa no provedor', async () => {
    const c = cenario()
    await signup(c.deps, entrada, AGORA)

    await pegaErro(() => signup(c.deps, { ...entrada, email: 'outra@loja.local' }, AGORA))

    /*
     * A ORDEM: o CNPJ e conferido ANTES de escrever no provedor. Se fosse
     * depois, sobraria uma credencial em sistema de terceiro sem loja nenhuma
     * deste lado — e ninguem aqui conseguiria apaga-la.
     */
    const orfa = await c.provider.verify({
      identifier: 'outra@loja.local',
      secret: entrada.secret,
    })
    expect(orfa).toBeUndefined()
  })

  it('e-mail ja usado e recusado com aviso claro, no campo do e-mail', async () => {
    const c = cenario()
    await signup(c.deps, entrada, AGORA)

    const erro = await pegaErro(() =>
      signup(c.deps, { ...entrada, cnpj: '11444777000161', phone: '41988887777' }, AGORA),
    )

    /* Achado do QA: a recusa precisa ser clara. A vaga de antes dava a mesma
       informacao a quem testasse; o limite da rota e que impede varrer. */
    expect(isAppError(erro) && erro.code).toBe('CONFLICT')
    expect((erro as Error).message).toMatch(/Já existe uma conta com este e-mail/)
    expect(isAppError(erro) && erro.fields[0]?.path).toBe('email')
  })

  it('e-mail com outra caixa ou espacos e o mesmo e-mail', async () => {
    const c = cenario()
    await signup(c.deps, entrada, AGORA)
    const repetido = signupInputSchema.parse({
      ...entrada,
      email: '  ANA@Mercearia.LOCAL ',
      cnpj: '11444777000161',
      phone: '41988887777',
    })
    const erro = await pegaErro(() => signup(c.deps, repetido, AGORA))
    expect(isAppError(erro) && erro.fields[0]?.path).toBe('email')
  })

  it('e-mail ja usado nao cria a segunda empresa', async () => {
    const c = cenario()
    await signup(c.deps, entrada, AGORA)

    await pegaErro(() => signup(c.deps, { ...entrada, cnpj: '11444777000161' }, AGORA))

    /* A credencial e a PRIMEIRA escrita depois da checagem de CNPJ: falhando
       ali, nada nosso foi criado. */
    expect(c.criados).toHaveLength(1)
  })

  it('quem cadastra a loja e dono dela', async () => {
    const c = cenario()

    const sessao = await signup(c.deps, entrada, AGORA)

    /* Papel menor deixaria a empresa sem ninguem que possa convidar o segundo
       usuario. */
    expect(sessao.memberships[0]?.role).toBe('owner')
  })

  it('telefone ja usado por outra conta e recusado antes de criar a credencial', async () => {
    const c = cenario()
    await signup(c.deps, { ...entrada, phone: '41999990000' }, AGORA)

    const erro = await pegaErro(() =>
      signup(
        c.deps,
        { ...entrada, email: 'outra@loja.local', cnpj: '11444777000161', phone: '41999990000' },
        AGORA,
      ),
    )

    /* Era um 500 do indice unico de `users`, com a credencial ja criada. */
    expect(erro).toMatchObject({ code: 'CONFLICT' })
    expect(isAppError(erro) && erro.fields[0]?.path).toBe('phone')
    expect(c.criados).toHaveLength(1)
  })

  it('o mesmo celular no formato antigo, de oito digitos, tambem e recusado', async () => {
    const c = cenario()
    await signup(c.deps, { ...entrada, phone: '41999990000' }, AGORA)

    /* (41) 9999-0000 e (41) 99999-0000 sao o mesmo WhatsApp. */
    const erro = await pegaErro(() =>
      signup(
        c.deps,
        { ...entrada, email: 'outra@loja.local', cnpj: '11444777000161', phone: '4199990000' },
        AGORA,
      ),
    )
    expect(isAppError(erro) && erro.fields[0]?.path).toBe('phone')
    /* Recusado ANTES da credencial: o e-mail novo nao ficou preso no provedor. */
    expect(
      await c.provider.verify({ identifier: 'outra@loja.local', secret: entrada.secret }),
    ).toBeUndefined()
    expect(c.criados).toHaveLength(1)
  })

  it('celular e obrigatorio no cadastro', () => {
    const { phone: _, ...semCelular } = entrada
    expect(signupInputSchema.safeParse(semCelular).success).toBe(false)
  })

  describe('aceite dos documentos legais — RF-02, LGPD art. 8 §1', () => {
    it('o cadastro grava a prova do aceite dos dois documentos', async () => {
      const c = cenario()

      await signup(c.deps, entrada, AGORA)

      /* Antes disto o aceite era so um checkbox que morria no navegador: a
         empresa nao tinha como provar o consentimento de ninguem. */
      expect(c.legalConsents.registros.map((r) => r.type).sort()).toEqual(['privacy', 'terms'])
    })

    it('guarda de onde veio o aceite, quando a requisicao informa', async () => {
      const c = cenario()

      await signup(c.deps, entrada, AGORA, { ip: '200.0.0.1', userAgent: 'Firefox' })

      expect(c.legalConsents.registros[0]?.ip).toBe('200.0.0.1')
      expect(c.legalConsents.registros[0]?.userAgent).toBe('Firefox')
    })

    it('a origem e opcional — sem ela o aceite continua valendo', async () => {
      const c = cenario()

      const sessao = await signup(c.deps, entrada, AGORA)

      expect(sessao.token).not.toBe('')
      expect(c.legalConsents.registros).toHaveLength(2)
    })
  })

  describe('cadastro como Parceiro — NR-115, ADR-0013', () => {
    /* NR-114: a candidatura so aparecia para quem abrisse o painel. */
    describe('aviso a quem aprova', () => {
      const comoParceiro = (email: string, cnpj: string) => ({
        ...entrada,
        email,
        cnpj,
        phone: `4198${cnpj.slice(0, 7)}`,
        account: {
          type: 'parceiro' as const,
          pixKey: '41999990000',
          pixKeyType: 'PHONE' as const,
          message: 'Quero divulgar o Buddy para meus clientes.',
          couponCode: 'ANA10',
        },
      })
      const comAviso = (c: ReturnType<typeof cenario>, alerta: object) =>
        ({ ...(c.deps as object), partnerAlert: alerta }) as never

      it('avisa com empresa, e-mail e cupom', async () => {
        const c = cenario()
        const avisos: unknown[] = []

        await signup(
          comAviso(c, { candidaturaRecebida: async (i: unknown) => void avisos.push(i) }),
          comoParceiro('ana@loja.local', '11222333000181'),
          AGORA,
        )

        expect(avisos).toEqual([
          expect.objectContaining({ email: 'ana@loja.local', couponCode: 'ANA10' }),
        ])
      })

      it('confirma a candidatura a quem se candidatou — achado do QA', async () => {
        const c = cenario()
        const recebidas: { email: string; couponCode: string | null }[] = []
        const deps = {
          ...(c.deps as object),
          applicantNotice: {
            recebida: async (i: { email: string; couponCode: string | null }) => {
              recebidas.push({ email: i.email, couponCode: i.couponCode })
            },
            aprovada: async () => {},
            recusada: async () => {},
          },
        } as never
        await signup(deps, comoParceiro('ana@loja.local', '11444777000161'), AGORA)
        expect(recebidas).toEqual([{ email: 'ana@loja.local', couponCode: 'ANA10' }])
      })

      it('lojista comum nao gera aviso', async () => {
        const c = cenario()
        const avisos: unknown[] = []

        await signup(
          comAviso(c, { candidaturaRecebida: async (i: unknown) => void avisos.push(i) }),
          entrada,
          AGORA,
        )

        expect(avisos).toHaveLength(0)
      })

      it('aviso que falha nao derruba o cadastro', async () => {
        const c = cenario()

        const sessao = await signup(
          comAviso(c, {
            candidaturaRecebida: async () => {
              throw new Error('smtp fora do ar')
            },
          }),
          comoParceiro('ana@loja.local', '11222333000181'),
          AGORA,
        )

        expect(sessao.activeCompanyId).toBeDefined()
        expect(await c.partners.mine(sessao.activeCompanyId!)).toMatchObject({ status: 'pending' })
      })
    })

    it('sem `account`, ninguem vira candidato — e o comportamento de sempre', async () => {
      const c = cenario()
      const sessao = await signup(c.deps, entrada, AGORA)

      const minha = await c.partners.mine(sessao.activeCompanyId!)
      expect(minha).toBeUndefined()
    })

    it('`account.type: "lojista"` explicito tambem nao candidata', async () => {
      const c = cenario()
      const sessao = await signup(c.deps, { ...entrada, account: { type: 'lojista' } }, AGORA)

      const minha = await c.partners.mine(sessao.activeCompanyId!)
      expect(minha).toBeUndefined()
    })

    it('cupom ja usado e recusado ANTES de criar a conta — nada fica pela metade', async () => {
      const c = cenario()
      const parceiro = (email: string, cnpj: string) => ({
        ...entrada,
        email,
        cnpj,
        phone: `4198${cnpj.slice(0, 7)}`,
        account: {
          type: 'parceiro' as const,
          pixKey: '41999990000',
          pixKeyType: 'PHONE' as const,
          message: 'Quero divulgar o Buddy para meus clientes.',
          couponCode: 'ANA10',
        },
      })
      await signup(c.deps, parceiro('ana@loja.local', '11222333000181'), AGORA)

      const erro = await pegaErro(() =>
        signup(c.deps, parceiro('bia@loja.local', '11444777000161'), AGORA),
      )

      /* Antes, o cupom repetido so estourava na candidatura, com a conta ja
         criada: a tela dizia "erro" e o e-mail ficava preso. */
      expect(erro).toMatchObject({ code: 'CONFLICT' })
      expect(c.criados).toHaveLength(1)
      expect(
        await c.provider.verify({ identifier: 'bia@loja.local', secret: entrada.secret }),
      ).toBeUndefined()
    })

    it('`account.type: "parceiro"` cria a candidatura pending, sessao continua abrindo normal', async () => {
      const c = cenario()
      const sessao = await signup(
        c.deps,
        {
          ...entrada,
          account: {
            type: 'parceiro',
            pixKey: '41999990000',
            pixKeyType: 'PHONE',
            message: 'Quero divulgar o Buddy para meus clientes.',
            couponCode: 'ANA10',
          },
        },
        AGORA,
      )

      /* A conta funciona como lojista imediatamente — so o cupom fica pendente. */
      expect(sessao.activeCompanyId).not.toBeNull()
      expect(sessao.memberships[0]?.role).toBe('owner')

      const minha = await c.partners.mine(sessao.activeCompanyId!)
      expect(minha?.status).toBe('pending')
      expect(minha?.couponCode).toBe('ANA10')
    })
  })

  describe('cupom de quem indicou — RF-114', () => {
    it('grava o vinculo com a empresa nova', async () => {
      const c = cenario()
      const sessao = await signup(c.deps, { ...entrada, referralCode: ' indica10 ' }, AGORA)

      expect(c.resgates).toEqual([{ code: 'indica10', companyId: sessao.activeCompanyId }])
    })

    it('cupom que nao existe recusa ANTES de criar a credencial', async () => {
      const c = cenario()
      const erro = await pegaErro(() =>
        signup(c.deps, { ...entrada, referralCode: 'NAOEXISTE' }, AGORA),
      )

      expect(erro).toMatchObject({ code: 'VALIDATION_FAILED' })
      expect(c.criados).toHaveLength(0)
      expect(c.resgates).toHaveLength(0)
    })
  })
})
