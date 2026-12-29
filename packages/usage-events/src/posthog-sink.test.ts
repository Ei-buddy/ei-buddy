import type { UsageEventRecord } from '@na-regua/contracts'
import { afterEach, describe, expect, it } from 'vitest'
import {
  FAKE_PROJECT_KEY,
  startFakePostHog,
  type FakePostHog,
} from './test-support/fake-posthog.js'
import { createUsageEvents, type UsageEvents, type UsageEventsConfig } from './posthog-sink.js'

/**
 * O que sai DE VERDADE pela rede — NR-412, RNF-034. O SDK e o real; so o endereco
 * e o de um servidor nosso, que guarda tudo.
 */

const BAKERY = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b01'
const OWNER = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b02'

const saleStarted: UsageEventRecord = {
  name: 'sale_started',
  occurredAt: new Date('2026-12-22T15:00:00.000Z'),
  platform: 'web',
  screen: '/app/vendas/nova',
  appVersion: '1.4.2',
  companyId: BAKERY,
  userId: OWNER,
}

const signupStarted: UsageEventRecord = {
  name: 'signup_started',
  occurredAt: new Date('2026-12-22T15:00:00.000Z'),
  platform: 'mobile',
  screen: '/criar-conta',
  companyId: null,
  userId: null,
}

const PERSONAL = {
  nome: 'Maria de Souza',
  cpf: '529.982.247-25',
  telefone: '41999887766',
  email: 'maria@exemplo.com.br',
  valor: 'R$ 1.234,56',
  ip: '203.0.113.7',
  url: '/app/clientes/3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b99',
  busca: '/app/clientes?q=souza',
}

let posthog: FakePostHog
let events: UsageEvents
let logged: string[]

async function start(
  options?: Parameters<typeof startFakePostHog>[0],
  over: Partial<UsageEventsConfig> = {},
) {
  posthog = await startFakePostHog(options)
  logged = []
  events = await createUsageEvents({
    isEnabled: true,
    projectKey: FAKE_PROJECT_KEY,
    host: posthog.host,
    environment: 'test',
    log: (message, fields) => logged.push(`${message} ${JSON.stringify(fields)}`),
    ...over,
  })
}

afterEach(async () => {
  await events?.close(200)
  await posthog?.stop()
})

const elapsedMs = async (action: () => unknown): Promise<number> => {
  const startedAt = performance.now()
  await action()
  return performance.now() - startedAt
}

describe('o que sai para o PostHog', () => {
  it('leva so a acao, a tela, a plataforma, a versao, a hora e os numeros internos', async () => {
    await start()

    events.sink.send(saleStarted)
    await events.close(2_000)

    expect(posthog.events).toEqual([
      {
        event: 'sale_started',
        uuid: expect.any(String),
        distinct_id: BAKERY,
        timestamp: '2026-12-22T15:00:00.000Z',
        options: { process_person_profile: true },
        properties: {
          platform: 'web',
          screen: '/app/vendas/nova',
          app_version: '1.4.2',
          user_id: OWNER,
          $geoip_disable: true,
        },
      },
    ])
  })

  it('o cadastro iniciado vai sem perfil, com identificador novo a cada um', async () => {
    await start()

    events.sink.send(signupStarted)
    events.sink.send(signupStarted)
    await events.close(2_000)

    expect(posthog.events.map((event) => [event.options, event.properties])).toEqual(
      Array(2).fill([
        { process_person_profile: false },
        { platform: 'mobile', screen: '/criar-conta', $geoip_disable: true },
      ]),
    )
    expect(new Set(posthog.events.map((event) => event.distinct_id)).size).toBe(2)
  })

  it('dado pessoal em qualquer campo nao chega la, nem ao log', async () => {
    await start()

    const fields = [...Object.keys(saleStarted), 'note', '$ip', '$set', 'distinct_id']
    for (const value of Object.values(PERSONAL)) {
      for (const field of fields) {
        events.sink.send({ ...saleStarted, [field]: value } as UsageEventRecord)
        events.sink.send({ ...saleStarted, [field]: { nested: [value] } } as never)
      }
    }
    /* O que esta certo segue saindo: a varredura abaixo nao e de um corpo vazio. */
    events.sink.send(saleStarted)
    await events.close(2_000)

    expect(posthog.events).toHaveLength(1)
    const everything = [...posthog.requests, ...logged].join('\n')
    for (const value of Object.values(PERSONAL)) expect(everything).not.toContain(value)
  })
})

describe('PostHog fora, lento ou desligado', () => {
  it('enviar nao espera, e encerrar desiste no prazo', async () => {
    await start({ answer: 'hang' })

    expect(await elapsedMs(() => events.sink.send(saleStarted))).toBeLessThan(200)
    expect(await elapsedMs(() => events.close(300))).toBeLessThan(1_500)
  })

  it('recusado la, vira um aviso so, sem o que foi enviado', async () => {
    await start({ answer: 401 })

    events.sink.send(saleStarted)
    await events.close(2_000)

    expect(logged).toHaveLength(1)
    expect(logged[0]).toContain('HTTP 401')
    expect(logged[0]).not.toContain(BAKERY)
    expect(logged[0]).not.toContain(FAKE_PROJECT_KEY)
  })

  it('ninguem do outro lado: nada lanca', async () => {
    await start()
    await posthog.stop()

    expect(() => events.sink.send(saleStarted)).not.toThrow()
    await expect(events.close(300)).resolves.toBeUndefined()
  })

  it.each([
    ['interruptor geral desligado', { isEnabled: false }],
    ['sem chave', { projectKey: undefined }],
    ['producao sem a politica', { environment: 'production', declaredProcessors: ['Sentry'] }],
  ])('%s: nada sai', async (_, over) => {
    await start({}, over)

    events.sink.send(saleStarted)
    await events.close(2_000)

    expect(events.sink.isOn).toBe(false)
    expect(events.offReason).toBeDefined()
    expect(posthog.requests).toEqual([])
  })
})
