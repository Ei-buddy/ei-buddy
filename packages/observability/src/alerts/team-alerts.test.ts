import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createErrorReporter, reportCrashes, withTeamAlerts, type CrashTarget } from '../node.ts'
import type { ErrorContext } from '../error-reporter.ts'
import {
  createFakeDiscord,
  createIncidentMemory,
  FAKE_WEBHOOK_TOKEN,
  type FakeDiscord,
} from '../test-support/index.ts'
import type { AlertStore } from './alert-throttle.ts'
import { createDiscordChannel, discordOffReason } from './discord-channel.ts'
import type { IncidentStore } from './incident-log.ts'
import { createTeamAlerts, type TeamAlertsConfig } from './team-alerts.ts'

/**
 * Do erro ate os bytes que chegam ao canal do time — spec 014, NR-405.
 *
 * O Discord e um servidor HTTP de verdade nesta maquina. O Redis de verdade esta
 * nos testes da api; aqui ele e um relogio e um mapa, para o tempo andar.
 */

const REQUEST_ID = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b01'
const COMPANY_ID = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b02'
const OTHER_COMPANY = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b03'
const USER_ID = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b04'
const SALE_ID = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b05'
const HOUR_MS = 60 * 60_000

const SALE: ErrorContext = {
  route: '/sales',
  method: 'POST',
  requestId: REQUEST_ID,
  companyId: COMPANY_ID,
  userId: USER_ID,
}

let discord: FakeDiscord
let clock: number
let logs: string[]

beforeEach(async () => {
  discord = await createFakeDiscord()
  clock = 0
  logs = []
})
afterEach(() => discord.close())

/** O Redis, com o prazo contado pelo relogio do teste. */
function createStore(): AlertStore & IncidentStore {
  const expiresAt = new Map<string, number>()
  const isAlive = (key: string) => (expiresAt.get(key) ?? 0) > clock
  async function set(key: string, _v: string, _px: 'PX', ms: number): Promise<'OK'>
  async function set(key: string, _v: string, _px: 'PX', ms: number, nx: 'NX'): Promise<'OK' | null>
  async function set(key: string, _v: string, _px: 'PX', ms: number, nx?: 'NX') {
    if (nx !== undefined && isAlive(key)) return null
    expiresAt.set(key, clock + ms)
    return 'OK' as const
  }
  return { ...createIncidentMemory(), set, del: async (key) => Number(expiresAt.delete(key)) }
}

const storeThat = (answer: () => Promise<never>): AlertStore & IncidentStore => ({
  set: answer,
  del: answer,
  zadd: answer,
  zrangebyscore: answer,
  zremrangebyscore: answer,
})
const refusingStore = storeThat(() => Promise.reject(new Error('ECONNREFUSED')))
const hangingStore = storeThat(() => new Promise<never>(() => undefined))

function buildAlerts(overrides: Partial<TeamAlertsConfig> = {}) {
  const { webhookUrl } = discord
  return createTeamAlerts({
    service: 'api',
    environment: 'staging',
    release: '0d7df3840d7df3840d7df384',
    /* O portao de producao so aceita o Discord; quem recebe e o `channel`. */
    webhookUrl: 'https://discord.com/api/webhooks/1/token',
    webUrl: 'https://eibuddy.example.com',
    channel: createDiscordChannel({ webhookUrl, retryDelaysMs: [5, 5], attemptTimeoutMs: 2_000 }),
    log: (level, message, fields) => logs.push(JSON.stringify({ level, message, ...fields })),
    now: () => clock,
    ...overrides,
  })
}

async function report(
  alerts: ReturnType<typeof createTeamAlerts>,
  error: unknown = new Error('x'),
  context: ErrorContext = SALE,
) {
  alerts.reporter.report(error, context)
  await alerts.reporter.flush(5_000)
}

/** Lancado sempre do mesmo ponto, como um defeito de verdade. */
const boom = (message = 'x') => new Error(message)

describe('a mensagem', () => {
  it('diz o ambiente, o que quebrou, os ids e onde olhar', async () => {
    const error = Object.assign(new Error('duplicate key'), {
      code: '23505',
      table_name: 'sales',
    })
    await report(buildAlerts({ sentryOrgSlug: 'eibuddy' }), error)

    expect(discord.texts()).toHaveLength(1)
    const text = discord.texts()[0]!
    expect(text).toContain('**Falha ao registrar uma venda** (homologação, api)')
    expect(text).toContain('Onde: `POST /sales`')
    expect(text).toContain('Erro: `Error: sqlstate=23505 table=sales`')
    expect(text).toContain(`Loja: \`${COMPANY_ID}\``)
    expect(text).toContain(`Usuário: \`${USER_ID}\``)
    expect(text).toContain(`Requisição: \`${REQUEST_ID}\``)
    expect(text).toContain('Código: `packages/observability/src/alerts/team-alerts.test.ts')
    expect(text).toContain(
      `<https://eibuddy.sentry.io/issues/?query=requestId%3A${REQUEST_ID}&statsPeriod=24h>`,
    )
    expect(text).toContain('<https://eibuddy.example.com/app/plataforma/auditoria>')
  })

  it('de um job leva a fila, a venda e a tela de Filas', async () => {
    await report(buildAlerts({ service: 'worker' }), boom(), {
      queue: 'invoice-issue',
      attempt: 5,
      maxAttempts: 5,
      jobRef: SALE_ID,
      companyId: COMPANY_ID,
    })

    const text = discord.texts()[0]!
    expect(text).toContain('**Falha ao emitir uma nota** (homologação, worker)')
    expect(text).toContain('Onde: `invoice-issue`')
    expect(text).toContain(`Venda ou mensagem: \`${SALE_ID}\``)
    expect(text).toContain('/app/plataforma/filas>')
    /* Sem o nome da organizacao, um link do Sentry nao abriria nada. */
    expect(text).not.toContain('sentry.io')
  })

  it('nao notifica ninguem por engano', async () => {
    await report(buildAlerts(), boom('@everyone @here'))

    const body = JSON.parse(discord.requests[0]!.body) as Record<string, unknown>
    expect(body.allowed_mentions).toEqual({ parse: [] })
    expect(discord.requests[0]!.body).not.toMatch(/@everyone|@here/)
  })
})

/* Este teste bloqueia o merge — spec 014, Testing Decisions. */
describe('dado pessoal nao sai', () => {
  /** Inventados. */
  const CPF = '529.982.247-25'
  const PHONE = '11987654321'
  const EMAIL = 'maria.souza@exemplo.com.br'
  const NAME = 'Maria Souza'
  const AMOUNT = '1.234,56'
  const ANY_PERSONAL = /529\.?982|98765|maria|souza|exemplo\.com|1\.?234[,.]56|123456/i
  const SENTENCE = [NAME, CPF, PHONE, EMAIL, AMOUNT].join(' ')

  const loadedError = () =>
    Object.assign(
      new Error(`${SENTENCE}\n    at ${NAME} (/apps/api/src/${PHONE}.ts:1:1)`, {
        cause: Object.assign(new Error(SENTENCE), { code: SENTENCE }),
      }),
      {
        name: NAME,
        code: '23505',
        detail: `Key (email)=(${EMAIL}) already exists.`,
        table_name: 'sales',
        constraint_name: NAME,
        parameters: [CPF, AMOUNT],
        provedor: NAME,
      },
    )

  it.each<[string, ErrorContext]>([
    ['venda', SALE],
    ['fila', { queue: 'invoice-issue', jobRef: PHONE, companyId: NAME }],
    ['ferramenta do Buddy', { tool: 'create_sale', requestId: SENTENCE, companyId: CPF }],
    ['erro novo', { route: `/clientes/${CPF}`, method: NAME, requestId: EMAIL, userId: PHONE }],
    ['processo que caiu', { level: 'fatal' }],
  ])('por %s', async (_name, context) => {
    await report(buildAlerts({ environment: 'production' }), loadedError(), context)

    expect(discord.requests).toHaveLength(1)
    expect(discord.requests[0]!.body).not.toMatch(ANY_PERSONAL)
    expect(logs.join('')).not.toMatch(ANY_PERSONAL)
  })
})

describe('quando avisa', () => {
  it('falha comum so avisa em producao, e so na primeira vez', async () => {
    const context = { route: '/clientes', method: 'GET' }
    await report(buildAlerts(), boom(), context)
    expect(discord.texts()).toHaveLength(0)

    const production = buildAlerts({ environment: 'production', store: createStore() })
    await report(production, boom(), context)
    clock += 24 * HOUR_MS
    await report(production, boom(), context)
    expect(discord.texts()).toHaveLength(1)
    expect(discord.texts()[0]).toContain('**Erro novo** (produção, api)')
  })

  it('processo que cai avisa antes de encerrar, mesmo sem Sentry', async () => {
    const sentry = await createErrorReporter({
      service: 'worker',
      dsn: undefined,
      environment: 'staging',
      release: undefined,
    })
    let crash: (error: unknown) => void = () => undefined
    const exited = new Promise<number>((resolve) => {
      const target: CrashTarget = { on: (_event, listener) => (crash = listener), exit: resolve }
      reportCrashes(
        withTeamAlerts(sentry, buildAlerts({ service: 'worker' })),
        () => undefined,
        target,
      )
    })
    crash(boom())

    expect(await exited).toBe(1)
    expect(discord.texts()[0]).toContain('**O worker caiu** (homologação, worker)')
  })

  it('taxa de erro alta avisa uma vez por hora', async () => {
    const alerts = buildAlerts()
    for (let i = 0; i < 50; i += 1) alerts.highErrorRate()
    await alerts.reporter.flush(5_000)
    clock += HOUR_MS + 1
    alerts.highErrorRate()
    await alerts.reporter.flush(5_000)

    expect(discord.texts()).toHaveLength(2)
    expect(discord.texts()[0]).toContain('**Muitos erros na api** (homologação)')
  })
})

describe('o mesmo erro, no maximo um por hora', () => {
  const REPEATED = 100

  it.each<[string, () => (AlertStore & IncidentStore) | undefined]>([
    ['com o Redis', createStore],
    ['com o Redis recusando', () => refusingStore],
    ['com o Redis pendurado', () => hangingStore],
  ])(
    '%s: cem erros juntos, um aviso; depois de uma hora, outro',
    async (_name, store) => {
      const alerts = buildAlerts({ store: store() })
      for (let i = 0; i < REPEATED; i += 1) {
        alerts.reporter.report(boom(`pedido ${i}`), {
          ...SALE,
          companyId: i % 2 === 0 ? COMPANY_ID : OTHER_COMPANY,
        })
      }
      await alerts.reporter.flush(5_000)
      expect(discord.texts()).toHaveLength(1)

      clock += HOUR_MS - 1_000
      await report(alerts, boom())
      expect(discord.texts()).toHaveLength(1)

      clock += 2_000
      await report(alerts, boom())
      expect(discord.texts()).toHaveLength(2)
      /* Pendurado, cada comando ao Redis espera 1 s, e sao cinco em sequencia. */
    },
    15_000,
  )

  it('vale entre api e worker, e depois de reiniciar', async () => {
    const store = createStore()
    await report(buildAlerts({ store }), boom(), {
      route: '/vendas/:id/nota',
      method: 'POST',
    })
    await report(buildAlerts({ store, service: 'worker' }), boom(), { queue: 'invoice-issue' })
    await report(buildAlerts({ store }), boom(), { route: '/vendas/:id/nota', method: 'POST' })

    expect(discord.texts()).toHaveLength(1)
  })

  it('erro diferente, ou em outra area, avisa', async () => {
    const alerts = buildAlerts({ store: createStore() })
    await report(alerts, boom())
    await report(alerts, Object.assign(boom(), { code: 'ECONNREFUSED' }))
    await report(alerts, boom(), { queue: 'invoice-issue' })
    await report(alerts, new TypeError('x'))

    expect(discord.texts()).toHaveLength(4)
  })

  it('muitos erros diferentes viram um aviso so, e os criticos tem cota propria', async () => {
    const alerts = buildAlerts({ environment: 'production', store: createStore() })
    for (let i = 0; i < 60; i += 1) {
      await report(alerts, 'sem stack', { route: `/rota-${i % 60}`, method: 'GET' })
    }
    expect(discord.texts()).toHaveLength(11)
    expect(discord.texts().at(-1)).toContain('**Vários erros diferentes ao mesmo tempo**')

    await report(alerts, boom())
    expect(discord.texts().at(-1)).toContain('**Falha ao registrar uma venda**')
  })
})

describe('Discord com problema', () => {
  it('fora do ar: tenta tres vezes, registra e a proxima ocorrencia avisa', async () => {
    discord.answerWith({ status: 503 })
    const store = createStore()
    const alerts = buildAlerts({ store })
    await report(alerts, boom())
    expect(discord.requests).toHaveLength(3)
    expect(logs).toHaveLength(1)
    expect(logs[0]).toContain('"reason":"HTTP 503"')

    discord.answerWith({ status: 200 })
    await report(alerts, boom())
    expect(discord.texts()).toHaveLength(0)
    clock += 61_000
    await report(alerts, boom())
    expect(discord.texts()).toHaveLength(1)
  })

  it('limite de taxa: espera o que ele pediu e entrega', async () => {
    discord.answerWith({ status: 429, headers: { 'retry-after': '0.3' } }, { status: 200 })
    const start = performance.now()
    await report(buildAlerts())

    expect(performance.now() - start).toBeGreaterThan(280)
    expect(discord.texts()).toHaveLength(1)
  })

  it.each([401, 404])('webhook apagado (%i): nao insiste', async (status) => {
    discord.answerWith({ status })
    await report(buildAlerts())
    expect(discord.requests).toHaveLength(1)
    expect(logs[0]).toContain(`HTTP ${status}`)
  })

  it('pendurado: `report` volta na hora e `flush` respeita o teto', async () => {
    discord.answerWith('hangs')
    const alerts = buildAlerts()
    const start = performance.now()
    alerts.reporter.report(boom(), SALE)
    expect(performance.now() - start).toBeLessThan(50)
    await alerts.reporter.flush(100)
    expect(performance.now() - start).toBeLessThan(400)
  })

  it('o log nunca tem o endereco do webhook', async () => {
    const { webhookUrl } = discord
    await discord.close()
    await report(buildAlerts({ channel: createDiscordChannel({ webhookUrl, retryDelaysMs: [] }) }))
    expect(logs).toHaveLength(1)
    expect(logs[0]).toContain('ECONNREFUSED')
    expect(logs[0]).not.toContain(FAKE_WEBHOOK_TOKEN)
    discord = await createFakeDiscord()
  })
})

describe('quando fica desligado', () => {
  const REAL = 'https://discord.com/api/webhooks/123456/abc-DEF_1'

  it.each<[string | undefined, string, boolean]>([
    [REAL, 'production', true],
    ['https://ptb.discord.com/api/webhooks/1/a', 'production', true],
    ['http://127.0.0.1:9/x', 'development', true],
    ['http://127.0.0.1:9/x', 'production', false],
    [undefined, 'production', false],
    ['nao e url', 'dev', false],
    ['https://discord.com.outro.example/api/webhooks/1/a', 'dev', false],
    ['https://discord.com/channels/1/2', 'dev', false],
  ])('%s em %s: ligado = %s', (url, environment, isOn) => {
    expect(discordOffReason(url, environment) === undefined).toBe(isOn)
  })

  it('o motivo nao repete o endereco, e nada quebra', async () => {
    const alerts = buildAlerts({ webhookUrl: `https://outro.example/${FAKE_WEBHOOK_TOKEN}` })
    await report(alerts)
    alerts.highErrorRate()

    expect(alerts.offReason).toContain('fora do formato')
    expect(alerts.offReason).not.toContain(FAKE_WEBHOOK_TOKEN)
    expect(discord.requests).toHaveLength(0)
  })
})
