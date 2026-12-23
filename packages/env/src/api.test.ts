import { describe, expect, it } from 'vitest'
import { loadApiEnv } from './api.js'

/** Conjunto minimo que passa. Cada teste varia um campo por vez. */
const base = {
  NODE_ENV: 'development',
  API_URL: 'http://localhost:3333',
  DATABASE_URL: 'postgresql://naregua:naregua@localhost:5432/naregua',
  REDIS_URL: 'redis://localhost:6379',
  JWT_SECRET: 'dev-only-nao-use-em-producao',
}

describe('loadApiEnv', () => {
  it('aceita o conjunto minimo e aplica os padroes', () => {
    const env = loadApiEnv(base)
    expect(env.API_PORT).toBe(3333)
    expect(env.LOG_LEVEL).toBe('info')
    expect(env.TZ).toBe('America/Sao_Paulo')
    expect(env.AUTH_PROVIDER).toBe('fake')
  })

  it('converte API_PORT de string para numero', () => {
    expect(loadApiEnv({ ...base, API_PORT: '8080' }).API_PORT).toBe(8080)
  })

  it('falha listando TODAS as variaveis com problema de uma vez, nao so a primeira', () => {
    expect.assertions(4)
    try {
      loadApiEnv({ NODE_ENV: 'development' })
    } catch (error) {
      const msg = (error as Error).message
      expect(msg).toContain('API_URL')
      expect(msg).toContain('DATABASE_URL')
      expect(msg).toContain('REDIS_URL')
      expect(msg).toContain('JWT_SECRET')
    }
  })

  it.each([
    [{ ...base, NODE_ENV: 'producao' }, 'NODE_ENV com valor que nao existe'],
    [{ ...base, API_URL: 'nao-e-uma-url' }, 'API_URL sem protocolo'],
    [{ ...base, API_PORT: '99999' }, 'API_PORT acima de 65535'],
    [{ ...base, API_PORT: 'oitenta' }, 'API_PORT nao numerico'],
    [{ ...base, DATABASE_URL: 'mysql://localhost/db' }, 'DATABASE_URL que nao e postgres'],
    [{ ...base, DATABASE_URL: '' }, 'DATABASE_URL vazia'],
    [{ ...base, REDIS_URL: 'http://localhost:6379' }, 'REDIS_URL sem protocolo redis'],
    [{ ...base, JWT_SECRET: '' }, 'JWT_SECRET vazio'],
    [{ ...base, LOG_LEVEL: 'verbose' }, 'LOG_LEVEL fora do enum'],
  ])('recusa %o (%s)', (entrada, _motivo) => {
    expect(() => loadApiEnv(entrada)).toThrow()
  })

  it('aceita rediss:// para Redis com TLS', () => {
    expect(() => loadApiEnv({ ...base, REDIS_URL: 'rediss://user:pass@host:6380' })).not.toThrow()
  })
})

/**
 * O segredo do Better Auth — ADR-0003.
 *
 * Opcional no schema e obrigatorio em `criarIdentidade`, e so quando
 * `AUTH_PROVIDER=better-auth`. Exigi-lo aqui barraria o boot local, onde o
 * provedor e o falso e este valor nao existe.
 */
describe('BETTER_AUTH_SECRET', () => {
  const trintaEDois = 'x'.repeat(32)

  it('e opcional — o modo fake nao tem segredo nenhum', () => {
    expect(loadApiEnv(base).BETTER_AUTH_SECRET).toBeUndefined()
  })

  it('aceita 32 caracteres', () => {
    expect(loadApiEnv({ ...base, BETTER_AUTH_SECRET: trintaEDois }).BETTER_AUTH_SECRET).toBe(
      trintaEDois,
    )
  })

  /*
   * Abaixo de 32 a propria biblioteca so escreve um aviso no log, e aviso em
   * log de boot ninguem le. Aqui vira recusa de subir.
   */
  it('recusa segredo curto', () => {
    expect(() => loadApiEnv({ ...base, BETTER_AUTH_SECRET: 'curto-demais' })).toThrow(
      /pelo menos 32 caracteres/,
    )
  })

  /* Vazia e o mesmo que ausente — `opcionalNaoVazia` apara e some com ela.
     Sem isto, um `BETTER_AUTH_SECRET=` no .env viraria segredo de zero
     caracteres em vez de "nao configurado". */
  it('trata string vazia como ausente', () => {
    expect(loadApiEnv({ ...base, BETTER_AUTH_SECRET: '' }).BETTER_AUTH_SECRET).toBeUndefined()
  })
})

/**
 * Assistente — ADR-0010 revisada em 2026-10-01.
 *
 * `OPENAI_API_KEY` e opcional no parse: sem ela a API sobe e o assistente
 * fica desligado. `AGENT_PROVIDER` nao e campo. Valor antigo no ambiente
 * nao falha o parse e nao cria um modo de servidor.
 */
describe('agente — ADR-0010', () => {
  it('nao expoe AGENT_PROVIDER e deixa a chave opcional', () => {
    const env = loadApiEnv(base)
    expect(env).not.toHaveProperty('AGENT_PROVIDER')
    expect(env.AGENT_MODEL).toBe('openai/gpt-6-luna')
    expect(env.OPENAI_API_KEY).toBeUndefined()
    expect(env.AGENT_MONTHLY_BUDGET_USD_CENTS).toBeUndefined()
    expect(env.AGENT_HARNESS).toBe(false)
  })

  it('aceita a chave e o modelo', () => {
    const env = loadApiEnv({
      ...base,
      OPENAI_API_KEY: 'sk-teste',
      AGENT_MODEL: 'openai/gpt-4o',
    })
    expect(env).not.toHaveProperty('AGENT_PROVIDER')
    expect(env.OPENAI_API_KEY).toBe('sk-teste')
    expect(env.AGENT_MODEL).toBe('openai/gpt-4o')
  })

  it('AGENT_PROVIDER legado nao falha o parse nem cria modo', () => {
    const env = loadApiEnv({ ...base, AGENT_PROVIDER: 'fake' })
    expect(env).not.toHaveProperty('AGENT_PROVIDER')
    expect(env.OPENAI_API_KEY).toBeUndefined()
    expect(env.AGENT_MODEL).toBe('openai/gpt-6-luna')
  })

  it('converte o teto mensal, e vazio fica sem teto', () => {
    const teto = (v: string) =>
      loadApiEnv({ ...base, AGENT_MONTHLY_BUDGET_USD_CENTS: v }).AGENT_MONTHLY_BUDGET_USD_CENTS
    expect(teto('500')).toBe(500)
    expect(teto('')).toBeUndefined()
    expect(() => teto('0')).toThrow()
    expect(() => teto('5.5')).toThrow()
  })

  it('o teto antigo, sem moeda, nao vira teto em dolar', () => {
    const env = loadApiEnv({ ...base, AGENT_MONTHLY_BUDGET_CENTS: '5000' })
    expect(env.AGENT_MONTHLY_BUDGET_USD_CENTS).toBeUndefined()
  })

  it('le a cotacao do dolar, e vazio fica sem cotacao — NR-410', () => {
    const rate = (v: string) => loadApiEnv({ ...base, USD_BRL_RATE: v }).USD_BRL_RATE
    expect(rate('5.4')).toBe(5.4)
    expect(rate('5,40')).toBe(5.4)
    expect(rate('')).toBeUndefined()
    expect(loadApiEnv(base).USD_BRL_RATE).toBeUndefined()
    /* Em centavos, com milhar, ou zero: melhor nao subir do que contar errado. */
    for (const wrong of ['540', '1.005,40', '5,4,0', '0']) expect(() => rate(wrong)).toThrow()
  })

  it('trata chave vazia como ausente', () => {
    expect(loadApiEnv({ ...base, OPENAI_API_KEY: '' }).OPENAI_API_KEY).toBeUndefined()
  })

  it('trata AGENT_HARNESS ausente, vazio e 0 como desligado', () => {
    expect(loadApiEnv(base).AGENT_HARNESS).toBe(false)
    expect(loadApiEnv({ ...base, AGENT_HARNESS: '' }).AGENT_HARNESS).toBe(false)
    expect(loadApiEnv({ ...base, AGENT_HARNESS: '0' }).AGENT_HARNESS).toBe(false)
  })

  it('aceita AGENT_HARNESS=1 como ligado', () => {
    expect(loadApiEnv({ ...base, AGENT_HARNESS: '1' }).AGENT_HARNESS).toBe(true)
  })

  it('recusa AGENT_HARNESS com valor que nao e 0 ou 1', () => {
    expect(() => loadApiEnv({ ...base, AGENT_HARNESS: 'yes' })).toThrow()
  })
})

/**
 * Presets do harness Studio — NR-121.
 *
 * Path opcional: ausente ou vazio cai no default versionavel. Customizar e
 * apontar para um arquivo fora do repo (ou um gitignored local).
 */
describe('AGENT_STUDIO_PRESETS', () => {
  it('aplica o default quando ausente', () => {
    expect(loadApiEnv(base).AGENT_STUDIO_PRESETS).toBe('packages/agent/studio/presets.json')
  })

  it('trata vazio e so espaco como default', () => {
    expect(loadApiEnv({ ...base, AGENT_STUDIO_PRESETS: '' }).AGENT_STUDIO_PRESETS).toBe(
      'packages/agent/studio/presets.json',
    )
    expect(loadApiEnv({ ...base, AGENT_STUDIO_PRESETS: '   ' }).AGENT_STUDIO_PRESETS).toBe(
      'packages/agent/studio/presets.json',
    )
  })

  it('honra um caminho customizado', () => {
    expect(
      loadApiEnv({ ...base, AGENT_STUDIO_PRESETS: '/tmp/studio-presets.json' })
        .AGENT_STUDIO_PRESETS,
    ).toBe('/tmp/studio-presets.json')
  })
})

describe('e-mail por SMTP — NR-014', () => {
  /*
   * `.env.example` escreve `SMTP_PORT=` para dizer "nao configurado", e
   * `z.coerce.number()` converte string vazia em ZERO — que reprova em
   * `.positive()` e derruba a api na subida, com uma mensagem sobre um numero
   * que ninguem escreveu. Foi assim que o E2E do navegador quebrou.
   */
  it('SMTP_PORT vazia conta como ausente, e nao como zero', () => {
    expect(loadApiEnv({ ...base, SMTP_PORT: '' }).SMTP_PORT).toBeUndefined()
  })

  it('o padrao e o adapter de log, que nao envia nada', () => {
    expect(loadApiEnv(base).EMAIL_PROVIDER).toBe('log')
  })

  it('SMTP_SECURE vira booleano', () => {
    expect(loadApiEnv({ ...base, SMTP_SECURE: 'true' }).SMTP_SECURE).toBe(true)
    expect(loadApiEnv(base).SMTP_SECURE).toBe(false)
  })
})

describe('ASAAS_AMBIENTE — NR-182', () => {
  it('ausente fica indefinido: a composicao decide pelo NODE_ENV', () => {
    expect(loadApiEnv(base).ASAAS_AMBIENTE).toBeUndefined()
  })

  it('aceita sandbox e producao', () => {
    expect(loadApiEnv({ ...base, ASAAS_AMBIENTE: 'sandbox' }).ASAAS_AMBIENTE).toBe('sandbox')
    expect(loadApiEnv({ ...base, ASAAS_AMBIENTE: 'producao' }).ASAAS_AMBIENTE).toBe('producao')
  })

  it('recusa qualquer outro valor, em vez de cair num ambiente por engano', () => {
    expect(() => loadApiEnv({ ...base, ASAAS_AMBIENTE: 'production' })).toThrow()
  })
})

/* De onde a Focus (NR-245) e o Asaas (NR-266) alcancam a api. */
describe.each(['FOCUS_WEBHOOK_BASE_URL', 'ASAAS_WEBHOOK_BASE_URL'] as const)('%s', (nome) => {
  it('ausente ou vazia fica indefinida: o provedor nao avisa, e ha o plano B', () => {
    expect(loadApiEnv(base)[nome]).toBeUndefined()
    expect(loadApiEnv({ ...base, [nome]: '' })[nome]).toBeUndefined()
  })

  it('aceita https e tira a barra do fim', () => {
    expect(loadApiEnv({ ...base, [nome]: 'https://api.eibuddy.com.br/' })[nome]).toBe(
      'https://api.eibuddy.com.br',
    )
  })

  it('recusa http: o aviso leva o segredo no cabecalho', () => {
    expect(() => loadApiEnv({ ...base, [nome]: 'http://api.eibuddy.com.br' })).toThrow(/https/)
  })
})

describe('FISCAL_PROVIDER na api — NR-246', () => {
  it('o padrao e o falso, como no worker', () => {
    expect(loadApiEnv(base).FISCAL_PROVIDER).toBe('fake')
  })

  it('aceita focusnfe e recusa o que nao conhece', () => {
    expect(loadApiEnv({ ...base, FISCAL_PROVIDER: 'focusnfe' }).FISCAL_PROVIDER).toBe('focusnfe')
    expect(() => loadApiEnv({ ...base, FISCAL_PROVIDER: 'outro' })).toThrow()
  })
})

describe('WHATSAPP_API_BASE_URL — NR-418', () => {
  const OFICIAL = 'https://graph.facebook.com'
  const producao = { ...base, NODE_ENV: 'production' }

  it.each([undefined, '', '  '])('ausente ou vazia (%j) vale o endereco oficial', (valor) => {
    expect(loadApiEnv({ ...base, WHATSAPP_API_BASE_URL: valor }).WHATSAPP_API_BASE_URL).toBe(
      OFICIAL,
    )
  })

  it('fora de producao aponta para o Fake, sem a barra do fim', () => {
    const env = loadApiEnv({ ...base, WHATSAPP_API_BASE_URL: 'http://127.0.0.1:4010/' })
    expect(env.WHATSAPP_API_BASE_URL).toBe('http://127.0.0.1:4010')
  })

  it.each(['nao-e-url', 'ftp://127.0.0.1'])('recusa %s em qualquer ambiente', (valor) => {
    expect(() => loadApiEnv({ ...base, WHATSAPP_API_BASE_URL: valor })).toThrow(
      /WHATSAPP_API_BASE_URL/,
    )
  })

  it.each([
    'http://127.0.0.1:4010',
    'http://graph.facebook.com',
    'https://graph.facebook.com.exemplo.invalid',
    'https://graph.facebook.com@exemplo.invalid',
    'https://exemplo.invalid/graph.facebook.com',
    'https://graph.facebook.com:8443',
  ])('em producao recusa %s, mesmo com o provedor falso', (valor) => {
    const subir = () => loadApiEnv({ ...producao, WHATSAPP_API_BASE_URL: valor })
    expect(subir).toThrow(/WHATSAPP_API_BASE_URL: em producao so pode ser/)
    expect(subir).not.toThrow(valor)
  })

  it.each([undefined, '', OFICIAL, `${OFICIAL}/`])('em producao aceita %j', (valor) => {
    expect(loadApiEnv({ ...producao, WHATSAPP_API_BASE_URL: valor }).WHATSAPP_API_BASE_URL).toBe(
      OFICIAL,
    )
  })
})
