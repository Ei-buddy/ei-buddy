import Fastify, { type FastifyInstance } from 'fastify'
import { afterEach, describe, expect, it } from 'vitest'
import { registerErrorHandler } from '../plugins/error-handler.js'
import { registerErrorReporting } from '../plugins/error-reporting.js'
import type { AuthenticatedPrincipal } from '../plugins/execution-context.js'
import { registerRateLimit } from '../plugins/rate-limit.js'
import { ErroDeIntegracao } from '@na-regua/contracts'
import { criarCadastroDeEmpresasFocusFalso } from '@na-regua/fiscal'
import { createErrorReporter } from '@na-regua/observability/node'
import { createCapturingTransport, FAKE_DSN } from '@na-regua/observability/test-support'
import {
  A1_ANTIGO_RC2,
  A1_MODERNO_ATE_2099,
  A1_VENCIDO_EM_2025,
  SENHA_DOS_CERTIFICADOS_DE_TESTE,
} from '../certificados-de-teste.js'
import { type CredenciaisFiscaisDeps, registerFiscalRoutes } from './fiscal.js'

/**
 * Configuracao da emissao fiscal — NR-042, RF-004, RNF-022.
 *
 * A cifragem tem teste proprio em `db`. Aqui se prova o que so a rota faz: que
 * segredo NAO volta na leitura, que a atualizacao e parcial, e que a falta da
 * chave desliga a tela em vez de derrubar a api.
 */

const PRINCIPAL: AuthenticatedPrincipal = {
  companyId: 'empresa-1',
  userId: 'usuario-1',
  role: 'owner',
}

/* Um A1 de verdade (autoassinado, de teste): desde a NR-214 a api abre o
   arquivo com a senha antes de guardar, e um "pfx de mentira" e recusado. */
const CERTIFICADO = A1_MODERNO_ATE_2099
const SENHA = SENHA_DOS_CERTIFICADOS_DE_TESTE

/*
 * Montado, e nao literal — e a varredura de segredos que pediu.
 *
 * A versao anterior tinha um literal com letras e digitos ao lado do campo do
 * token, e a CI o marcou como `generic-api-key`. O scanner estava certo em
 * desconfiar: e exatamente o que uma credencial vazada parece.
 *
 * O exemplo NAO e reproduzido aqui nem em comentario — a regra olha a
 * vizinhanca do texto, e escreve-lo de novo faria a varredura reprovar de novo,
 * agora por causa da explicacao.
 *
 * A saida NAO foi abrir excecao no `.gitleaks.toml`. O proprio arquivo diz que
 * ele "so abre excecao, nunca afrouxa uma regra", e liberar este caminho
 * cegaria a varredura para um vazamento de verdade aqui depois. Entao o dado de
 * teste e que mudou — reconhecivelmente falso, como docs/engenharia/testes.md
 * ja pede para CPF e CNPJ.
 */
const TOKEN_DE_TESTE = ['token', 'de', 'teste', 'sem', 'valor'].join('-')

type Endereco = {
  cep: string
  logradouro: string
  numero: string
  bairro: string
  municipio: string
  uf: string
}

const ENDERECO: Endereco = {
  cep: '01310100',
  logradouro: 'Avenida Paulista',
  numero: '1000',
  bairro: 'Bela Vista',
  municipio: 'Sao Paulo',
  uf: 'SP',
}

function guardaEmMemoria(endereco: Endereco = ENDERECO, emiteNfse = false) {
  const gravado: Record<string, string | undefined> = {}

  const deps: CredenciaisFiscaisDeps = {
    ambiente: 'homologacao',
    fiscalCredentials: {
      salvar: async (e) => {
        /* Imita o `COALESCE` do repositorio: o que nao veio nao e apagado. */
        if (e.focusToken !== undefined) gravado.token = e.focusToken
        if (e.certificadoBase64 !== undefined) {
          gravado.certificado = e.certificadoBase64
          gravado.senha = e.senhaDoCertificado
          gravado.vence = e.certificadoVenceEm
        }
        if (e.cscProducao !== undefined) {
          gravado.cscProdId = e.cscProducao.id
          gravado.cscProd = e.cscProducao.codigo
        }
      },
      situacao: async () => ({
        temToken: gravado.token !== undefined,
        temCertificado: gravado.certificado !== undefined,
        certificadoVenceEm: gravado.vence ?? null,
        temCscProducao: gravado.cscProd !== undefined,
        temCscHomologacao: false,
        focusSincronizadaEm: gravado.focusEm ?? null,
        focusErro: gravado.focusErro ?? null,
      }),
      dadosParaFocus: async () => ({
        ...(gravado.focusId === undefined ? {} : { focusId: gravado.focusId }),
        razaoSocial: 'Loja Teste LTDA',
        cnpj: '12345678000195',
        regime: 'simples_nacional',
        endereco,
        ...(gravado.certificado === undefined
          ? {}
          : { certificado: { base64: gravado.certificado, senha: gravado.senha ?? '' } }),
        ...(gravado.cscProd === undefined
          ? {}
          : { cscProducao: { id: gravado.cscProdId ?? '', codigo: gravado.cscProd } }),
        emiteNfse,
      }),
      registrarFocus: async (_id, r) => {
        if (r.ok) {
          gravado.focusId = r.empresa.focusId
          gravado.token = r.empresa.tokenProducao
          gravado.focusEm = '2026-10-21T12:00:00.000Z'
          gravado.focusErro = undefined
        } else {
          gravado.focusErro = r.mensagem
        }
      },
    },
  }

  return { deps, gravado }
}

const SEM_FOCUS = { available: false, syncedAt: null, error: null }

async function buildApp(comChave = true, principal: AuthenticatedPrincipal | null = PRINCIPAL) {
  const memoria = guardaEmMemoria()
  const app = Fastify({ logger: false })
  registerErrorHandler(app)
  await registerRateLimit(app)
  app.addHook('onRequest', async (request) => {
    if (principal !== null) request.principal = principal
  })
  registerFiscalRoutes(app, comChave ? memoria.deps : null)
  return { app, memoria }
}

let app: FastifyInstance

afterEach(async () => {
  await app?.close()
})

describe('ler a configuracao', () => {
  it('empresa sem nada configurado responde tudo falso, e nao 404', async () => {
    const c = await buildApp()
    app = c.app

    const r = await app.inject({ method: 'GET', url: '/empresa/credenciais-fiscais' })

    /* "Nunca configurou" e uma resposta. 404 diria que a tela nao existe. */
    expect(r.statusCode).toBe(200)
    expect(r.json()).toEqual({
      environment: 'homologacao',
      hasToken: false,
      hasCertificate: false,
      certificateExpiresAt: null,
      hasCscProduction: false,
      hasCscHomologation: false,
      focus: SEM_FOCUS,
    })
  })

  it('NUNCA devolve o segredo', async () => {
    const c = await buildApp()
    app = c.app

    await app.inject({
      method: 'PUT',
      url: '/empresa/credenciais-fiscais',
      payload: { focusToken: TOKEN_DE_TESTE },
    })

    const r = await app.inject({ method: 'GET', url: '/empresa/credenciais-fiscais' })

    /* Devolver o token para a tela "conferir" seria desfazer a cifragem na
       saida — o segredo passaria por HTTP e ficaria no cache do navegador. */
    expect(r.body).not.toContain(TOKEN_DE_TESTE)
    expect(r.json().hasToken).toBe(true)
  })
})

describe('gravar', () => {
  it('trocar so o certificado nao apaga o token', async () => {
    const c = await buildApp()
    app = c.app

    await app.inject({
      method: 'PUT',
      url: '/empresa/credenciais-fiscais',
      payload: { focusToken: TOKEN_DE_TESTE },
    })

    const r = await app.inject({
      method: 'PUT',
      url: '/empresa/credenciais-fiscais',
      payload: {
        certificateBase64: CERTIFICADO,
        certificatePassword: SENHA,
        certificateExpiresAt: '2027-03-15',
      },
    })

    /* Um formulario que envia so o campo alterado nao pode apagar o resto.
       E a validade guardada e a do ARQUIVO (NR-214), nao a digitada. */
    expect(r.json()).toEqual({
      environment: 'homologacao',
      hasToken: true,
      hasCertificate: true,
      certificateExpiresAt: '2099-12-31',
      hasCscProduction: false,
      hasCscHomologation: false,
      focus: SEM_FOCUS,
    })
  })

  it('certificado sem senha e recusado', async () => {
    const c = await buildApp()
    app = c.app

    const r = await app.inject({
      method: 'PUT',
      url: '/empresa/credenciais-fiscais',
      payload: { certificateBase64: CERTIFICADO },
    })

    /* Certificado sem senha nao abre. Guardar assim so adiaria a descoberta
       para a primeira emissao. */
    expect(r.statusCode).toBe(400)
  })

  it('sem a validade digitada, ela sai do proprio certificado — NR-214', async () => {
    const c = await buildApp()
    app = c.app

    const r = await app.inject({
      method: 'PUT',
      url: '/empresa/credenciais-fiscais',
      payload: { certificateBase64: CERTIFICADO, certificatePassword: SENHA },
    })

    expect(r.statusCode).toBe(200)
    expect(r.json().certificateExpiresAt).toBe('2099-12-31')
  })

  describe('o certificado e aberto antes de guardar — NR-214', () => {
    const enviar = async (payload: Record<string, unknown>) => {
      const c = await buildApp()
      app = c.app
      const r = await app.inject({ method: 'PUT', url: '/empresa/credenciais-fiscais', payload })
      return { r, memoria: c.memoria }
    }

    it('senha errada: 400 no campo da senha, e nada e guardado', async () => {
      const { r, memoria } = await enviar({
        certificateBase64: CERTIFICADO,
        certificatePassword: 'outra-senha',
      })
      expect(r.statusCode).toBe(400)
      expect(r.json().error.message).toBe(
        'A senha não abre este certificado. Confira e envie de novo.',
      )
      expect(r.json().error.fields?.[0]?.path).toBe('certificatePassword')
      expect(memoria.gravado.certificado).toBeUndefined()
    })

    it('arquivo que nao e certificado: 400, e nada e guardado', async () => {
      const { r, memoria } = await enviar({
        certificateBase64: Buffer.from('uma planilha qualquer').toString('base64'),
        certificatePassword: SENHA,
      })
      expect(r.statusCode).toBe(400)
      expect(r.json().error.message).toMatch(/não é um certificado A1/)
      expect(memoria.gravado.certificado).toBeUndefined()
    })

    it('certificado vencido: 400 dizendo quando venceu', async () => {
      const { r, memoria } = await enviar({
        certificateBase64: A1_VENCIDO_EM_2025,
        certificatePassword: SENHA,
      })
      expect(r.statusCode).toBe(400)
      expect(r.json().error.message).toBe(
        'Este certificado venceu em 31/12/2024. Envie o certificado renovado.',
      )
      expect(memoria.gravado.certificado).toBeUndefined()
    })

    it('formato antigo (RC2): le a validade do arquivo no modo legado (DEC-028)', async () => {
      /* Sem data digitada: antes pedia a data; agora le do arquivo. */
      const sem = await enviar({ certificateBase64: A1_ANTIGO_RC2, certificatePassword: SENHA })
      expect(sem.r.statusCode).toBe(200)
      expect(sem.r.json().certificateExpiresAt).toBe('2099-12-31')

      /* Com outra digitada, vale a do arquivo — como no formato moderno. */
      const com = await enviar({
        certificateBase64: A1_ANTIGO_RC2,
        certificatePassword: SENHA,
        certificateExpiresAt: '2028-06-30',
      })
      expect(com.r.statusCode).toBe(200)
      expect(com.r.json().certificateExpiresAt).toBe('2099-12-31')
    })

    it('formato antigo com a senha errada tambem e recusado', async () => {
      const { r } = await enviar({
        certificateBase64: A1_ANTIGO_RC2,
        certificatePassword: 'outra-senha',
        certificateExpiresAt: '2028-06-30',
      })
      expect(r.statusCode).toBe(400)
      expect(r.json().error.fields?.[0]?.path).toBe('certificatePassword')
    })

    it('validade sem certificado e recusada', async () => {
      const { r } = await enviar({ certificateExpiresAt: '2028-06-30' })
      expect(r.statusCode).toBe(400)
    })
  })

  it('corpo vazio e recusado, em vez de gravar nada em silencio', async () => {
    const c = await buildApp()
    app = c.app

    const r = await app.inject({
      method: 'PUT',
      url: '/empresa/credenciais-fiscais',
      payload: {},
    })

    expect(r.statusCode).toBe(400)
  })

  it('recusa base64 corrompido antes de guardar', async () => {
    const c = await buildApp()
    app = c.app

    const r = await app.inject({
      method: 'PUT',
      url: '/empresa/credenciais-fiscais',
      payload: {
        certificateBase64: 'nao é base64!!',
        certificatePassword: SENHA,
        certificateExpiresAt: '2027-03-15',
      },
    })

    /* Guardar bytes truncados daria um certificado que so falha na emissao —
       longe daqui, e sem dizer que o upload foi que corrompeu. */
    expect(r.statusCode).toBe(400)
    expect(c.memoria.gravado.certificado).toBeUndefined()
  })
})

describe('quando falta a chave de cifragem', () => {
  it('responde 503 com explicacao, e nao 404', async () => {
    const c = await buildApp(false)
    app = c.app

    const r = await app.inject({ method: 'GET', url: '/empresa/credenciais-fiscais' })

    /*
     * 404 diria "esta tela nao existe" para quem so precisa saber que o
     * servidor esta sem a chave. A acao de quem le e diferente nos dois casos:
     * um e "voce se enganou de endereco", o outro e "fale com o suporte".
     */
    expect(r.statusCode).toBe(503)
    expect(r.json().error.message).toContain('chave de cifragem')
  })

  it('a escrita tambem recusa, em vez de guardar em texto puro', async () => {
    const c = await buildApp(false)
    app = c.app

    const r = await app.inject({
      method: 'PUT',
      url: '/empresa/credenciais-fiscais',
      payload: { focusToken: TOKEN_DE_TESTE },
    })

    expect(r.statusCode).toBe(503)
  })
})

describe('quem pode', () => {
  it('sem sessao, 401', async () => {
    const c = await buildApp(true, null)
    app = c.app

    expect(
      (await app.inject({ method: 'GET', url: '/empresa/credenciais-fiscais' })).statusCode,
    ).toBe(401)
  })
})

describe('cadastro na Focus como revenda — NR-183', () => {
  const COMPLETO = {
    certificateBase64: CERTIFICADO,
    certificatePassword: SENHA,
    cscProduction: { id: '000001', code: 'CSC-DE-TESTE-123' },
  }

  async function comFocus(
    cadastro: NonNullable<CredenciaisFiscaisDeps['cadastroFocus']>,
    endereco?: Endereco,
    emiteNfse = false,
  ) {
    const memoria = guardaEmMemoria(endereco, emiteNfse)
    const a = Fastify({ logger: false })
    registerErrorHandler(a)
    await registerRateLimit(a)
    a.addHook('onRequest', async (request) => {
      request.principal = PRINCIPAL
    })
    registerFiscalRoutes(a, { ...memoria.deps, cadastroFocus: cadastro })
    return { app: a, memoria }
  }

  it('salvar certificado e CSC cadastra na Focus e guarda os tokens', async () => {
    const focus = criarCadastroDeEmpresasFocusFalso()
    const c = await comFocus(focus)
    app = c.app

    const r = await app.inject({
      method: 'PUT',
      url: '/empresa/credenciais-fiscais',
      payload: COMPLETO,
    })

    expect(r.statusCode).toBe(200)
    expect(focus.chamadas).toHaveLength(1)
    expect(focus.chamadas[0]).toMatchObject({
      regimeTributario: 1,
      cscProducao: { id: '1', codigo: 'CSC-DE-TESTE-123' },
      certificado: { base64: CERTIFICADO, senha: SENHA },
    })
    expect(r.json().focus).toEqual({
      available: true,
      syncedAt: '2026-10-21T12:00:00.000Z',
      error: null,
    })
    expect(r.json().hasToken).toBe(true)
    expect(JSON.stringify(r.json())).not.toContain('CSC-DE-TESTE-123')
  })

  it('a segunda vez atualiza a mesma empresa, com o id guardado', async () => {
    const focus = criarCadastroDeEmpresasFocusFalso()
    const c = await comFocus(focus)
    app = c.app

    await app.inject({ method: 'PUT', url: '/empresa/credenciais-fiscais', payload: COMPLETO })
    await app.inject({
      method: 'PUT',
      url: '/empresa/credenciais-fiscais',
      payload: { cscProduction: { id: '2', code: 'CSC-NOVO-DE-TESTE' } },
    })

    expect(focus.chamadas[1]?.focusId).toBe('focus-12345678000195')
  })

  it('sem endereco da empresa, nem chama a Focus e diz o que falta', async () => {
    const focus = criarCadastroDeEmpresasFocusFalso()
    const c = await comFocus(focus, { ...ENDERECO, logradouro: '' })
    app = c.app

    const r = await app.inject({
      method: 'PUT',
      url: '/empresa/credenciais-fiscais',
      payload: COMPLETO,
    })

    expect(focus.chamadas).toHaveLength(0)
    expect(r.json().focus.error).toMatch(/endereço completo/)
  })

  it('loja so de servico se cadastra sem CSC, com a NFS-e nacional ligada — NR-240', async () => {
    const focus = criarCadastroDeEmpresasFocusFalso()
    const c = await comFocus(focus, undefined, true)
    app = c.app

    const r = await app.inject({
      method: 'PUT',
      url: '/empresa/credenciais-fiscais',
      payload: { certificateBase64: CERTIFICADO, certificatePassword: SENHA },
    })

    expect(r.statusCode).toBe(200)
    expect(focus.chamadas).toHaveLength(1)
    expect(focus.chamadas[0]?.emiteNfse).toBe(true)
    expect(r.json().focus.error).toBeNull()
  })

  it('loja sem servico continua precisando do CSC para se cadastrar', async () => {
    const focus = criarCadastroDeEmpresasFocusFalso()
    const c = await comFocus(focus)
    app = c.app

    const r = await app.inject({
      method: 'PUT',
      url: '/empresa/credenciais-fiscais',
      payload: { certificateBase64: CERTIFICADO, certificatePassword: SENHA },
    })

    expect(focus.chamadas).toHaveLength(0)
    expect(r.json().focus.error).toMatch(/CSC da NFC-e/)
  })

  it('recusa da Focus aparece na tela, e a credencial continua guardada', async () => {
    const c = await comFocus({
      salvar: async () => ({ ok: false, mensagem: 'certificado nao abre' }),
    })
    app = c.app

    const r = await app.inject({
      method: 'PUT',
      url: '/empresa/credenciais-fiscais',
      payload: COMPLETO,
    })

    expect(r.statusCode).toBe(200)
    expect(r.json().hasCertificate).toBe(true)
    expect(r.json().focus.error).toBe('certificado nao abre')
  })

  it('Focus fora do ar nao derruba o salvar: vira aviso para tentar de novo', async () => {
    const c = await comFocus({
      salvar: async () => {
        throw new ErroDeIntegracao('fora do ar', {
          provedor: 'focusnfe',
          operacao: 'POST',
          status: 503,
        })
      },
    })
    app = c.app
    const sentry = createCapturingTransport()
    const { reporter } = await createErrorReporter({
      service: 'api',
      dsn: FAKE_DSN,
      environment: 'staging',
      release: undefined,
      transport: sentry.transport,
    })
    registerErrorReporting(app, reporter)

    const r = await app.inject({
      method: 'PUT',
      url: '/empresa/credenciais-fiscais',
      payload: COMPLETO,
    })
    await reporter.flush(1_000)

    expect(r.statusCode).toBe(200)
    expect(r.json().focus.error).toMatch(/salve de novo/)
    /* A tela mostra a frase, e o time tambem precisa saber — NR-401. */
    expect(sentry.events()[0]?.transaction).toBe('PUT /empresa/credenciais-fiscais')
    expect(sentry.events()[0]?.exception.values[0]?.value).toContain('provider=focusnfe status=503')
  })
})

describe('gatilho da NFS-e depois do cadastro na Focus — NR-245', () => {
  const SO_CERTIFICADO = { certificateBase64: CERTIFICADO, certificatePassword: SENHA }

  async function comGatilho(
    garantir: NonNullable<CredenciaisFiscaisDeps['garantirGatilhoNfsen']>,
    cadastro: NonNullable<
      CredenciaisFiscaisDeps['cadastroFocus']
    > = criarCadastroDeEmpresasFocusFalso(),
  ) {
    const memoria = guardaEmMemoria(ENDERECO, true)
    const a = Fastify({ logger: false })
    registerErrorHandler(a)
    await registerRateLimit(a)
    a.addHook('onRequest', async (request) => {
      request.principal = PRINCIPAL
    })
    registerFiscalRoutes(a, {
      ...memoria.deps,
      cadastroFocus: cadastro,
      garantirGatilhoNfsen: garantir,
    })
    return a
  }

  it('cadastro aceito garante o gatilho, com o CNPJ e a NFS-e da empresa', async () => {
    const pedidos: Array<{ companyId: string; cnpj: string; emiteNfse: boolean }> = []
    app = await comGatilho(async (e) => {
      pedidos.push(e)
      return 'criado'
    })

    const r = await app.inject({
      method: 'PUT',
      url: '/empresa/credenciais-fiscais',
      payload: SO_CERTIFICADO,
    })

    expect(r.statusCode).toBe(200)
    expect(pedidos).toEqual([{ companyId: 'empresa-1', cnpj: '12345678000195', emiteNfse: true }])
  })

  it('gatilho recusado nao vira erro na tela: a nota segue pela consulta do worker', async () => {
    app = await comGatilho(async () => {
      throw new ErroDeIntegracao('Focus NFe recusou o gatilho da NFS-e (400).', {
        provedor: 'focusnfe',
        operacao: 'POST /hooks',
        status: 400,
      })
    })

    const r = await app.inject({
      method: 'PUT',
      url: '/empresa/credenciais-fiscais',
      payload: SO_CERTIFICADO,
    })

    expect(r.statusCode).toBe(200)
    expect(r.json().focus).toMatchObject({ available: true, error: null })
  })

  it('cadastro recusado pela Focus nao tenta o gatilho', async () => {
    let chamou = false
    app = await comGatilho(
      async () => {
        chamou = true
        return 'criado'
      },
      { salvar: async () => ({ ok: false, mensagem: 'certificado nao abre' }) },
    )

    await app.inject({
      method: 'PUT',
      url: '/empresa/credenciais-fiscais',
      payload: SO_CERTIFICADO,
    })

    expect(chamou).toBe(false)
  })
})
