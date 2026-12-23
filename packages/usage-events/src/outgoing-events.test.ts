import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { UsageEventRecord } from '@na-regua/contracts'
import { afterEach, describe, expect, it } from 'vitest'
import { FAKE_PROJECT_KEY, startFakePostHog, type FakePostHog } from './test-support/index.js'
import { createUsageEvents, type UsageEvents } from './posthog-sink.js'

/** A fila antes de apagar uma loja, com o SDK de verdade — NR-416. */

const BAKERY = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b01'
const MARKET = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b77'

const saleOf = (companyId: string): UsageEventRecord => ({
  name: 'sale_started',
  occurredAt: new Date('2026-12-22T15:00:00.000Z'),
  platform: 'web',
  screen: '/app/vendas/nova',
  companyId,
  userId: null,
})

let posthog: FakePostHog | undefined
let events: UsageEvents

async function start(host: string, isEnabled = true) {
  events = await createUsageEvents({
    isEnabled,
    projectKey: FAKE_PROJECT_KEY,
    host,
    environment: 'test',
    log: () => {},
  })
}

/** Um endereco local em que ninguem atende. */
async function deadHost(): Promise<string> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  await new Promise((resolve) => server.close(resolve))
  return `http://127.0.0.1:${port}`
}

afterEach(async () => {
  await events.close(200)
  await posthog?.stop()
  posthog = undefined
})

describe('ainda ha evento desta loja a caminho?', () => {
  it('entrega o que faltava e diz quando saiu o ultimo dela', async () => {
    posthog = await startFakePostHog()
    await start(posthog.host)
    const before = Date.now()
    events.sink.send(saleOf(BAKERY))

    const delivered = await events.outgoing.lastDeliveryOf(BAKERY)
    expect(delivered?.getTime()).toBeGreaterThanOrEqual(before)
    expect(posthog.events).toHaveLength(1)
    expect(await events.outgoing.lastDeliveryOf(MARKET)).toBeUndefined()
  })

  it('sem rede o evento espera na fila: a loja dele nao passa, a vizinha passa', async () => {
    await start(await deadHost())
    events.sink.send(saleOf(BAKERY))

    await expect(events.outgoing.lastDeliveryOf(BAKERY)).rejects.toThrow('na fila')
    expect(await events.outgoing.lastDeliveryOf(MARKET)).toBeUndefined()
  }, 20_000)

  it('evento que o PostHog recusou saiu da fila, e nao prende a loja', async () => {
    posthog = await startFakePostHog({ answer: 401 })
    await start(posthog.host)
    events.sink.send(saleOf(BAKERY))

    await expect(events.outgoing.lastDeliveryOf(BAKERY)).resolves.toBeInstanceOf(Date)
  })

  it('com o envio desligado nao ha fila', async () => {
    await start('http://127.0.0.1:1', false)
    expect(await events.outgoing.lastDeliveryOf(BAKERY)).toBeUndefined()
  })
})
