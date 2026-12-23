import type { UsageEventRecord } from '@na-regua/contracts'
import { describe, expect, it } from 'vitest'
import type { ExecutionContext } from '../context.js'
import type { UsageSubject } from '../ports/usage-events.js'
import {
  recordAnonymousUsageEvent,
  recordServerUsageEvent,
  recordUsageEvents,
  type UsageEventsDeps,
} from './record-usage-events.js'

const NOW = new Date('2026-12-22T15:00:00.000Z')
const BAKERY = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b01'
const OWNER = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b02'

const ctx: ExecutionContext = {
  companyId: BAKERY,
  userId: OWNER,
  role: 'owner',
  channel: 'app',
  requestId: 'req-1',
  now: NOW,
}

function fakeDestination({
  isOn = true,
  isMeasured = async (_: UsageSubject) => true,
}: {
  isOn?: boolean
  isMeasured?: (subject: UsageSubject) => Promise<boolean>
} = {}) {
  const sent: UsageEventRecord[] = []
  const deps: UsageEventsDeps = {
    usageEvents: { isOn, send: (event) => void sent.push(event) },
    usageMeasurement: { isMeasured },
  }
  return { deps, sent }
}

const started = { name: 'sale_started', platform: 'web', screen: '/app/vendas/nova' }

describe('lote vindo da tela', () => {
  it('leva a loja e a pessoa da sessao, e a hora do servidor', async () => {
    const { deps, sent } = fakeDestination()

    const output = await recordUsageEvents(deps, ctx, { events: [{ ...started, ageMs: 2_000 }] })

    expect(output).toEqual({ accepted: 1, rejected: [] })
    expect(sent).toEqual([
      {
        ...started,
        companyId: BAKERY,
        userId: OWNER,
        occurredAt: new Date('2026-12-22T14:59:58.000Z'),
      },
    ])
  })

  it('recusa os ruins um a um, e os bons seguem', async () => {
    const { deps, sent } = fakeDestination()

    const output = await recordUsageEvents(deps, ctx, {
      events: [
        { ...started, name: 'cpf_digitado' },
        started,
        { ...started, note: 'Maria de Souza' },
        { ...started, name: 'sale_completed' },
        { ...started, name: 'signup_started' },
        { ...started, companyId: 'outra-loja' },
        /* Nome que existe em todo objeto do JavaScript, e nao no catalogo. */
        { ...started, name: 'toString' },
        null,
        'texto solto',
        { ...started, name: 'sale_abandoned' },
      ],
    })

    expect(output).toEqual({
      accepted: 2,
      rejected: [
        { index: 0, reason: 'unknown_event' },
        { index: 2, reason: 'invalid_fields' },
        { index: 3, reason: 'not_accepted_here' },
        { index: 4, reason: 'not_accepted_here' },
        { index: 5, reason: 'invalid_fields' },
        { index: 6, reason: 'unknown_event' },
        { index: 7, reason: 'unknown_event' },
        { index: 8, reason: 'unknown_event' },
      ],
    })
    expect(sent.map((event) => event.name)).toEqual(['sale_started', 'sale_abandoned'])
  })

  it('nao repassa nada da loja que pediu para nao ser medida, e responde igual', async () => {
    const { deps, sent } = fakeDestination({
      isMeasured: async ({ companyId }) => companyId !== BAKERY,
    })

    expect(await recordUsageEvents(deps, ctx, { events: [started] })).toEqual({
      accepted: 1,
      rejected: [],
    })
    expect(sent).toEqual([])
  })

  it('desligado, responde igual e nem consulta o banco', async () => {
    const { deps, sent } = fakeDestination({
      isOn: false,
      isMeasured: () => Promise.reject(new Error('banco fora')),
    })

    expect((await recordUsageEvents(deps, ctx, { events: [started] })).accepted).toBe(1)
    expect(sent).toEqual([])
  })
})

describe('cadastro iniciado, antes do login', () => {
  it('sai sem loja nem pessoa', () => {
    const { deps, sent } = fakeDestination()

    recordAnonymousUsageEvent(
      deps,
      { name: 'signup_started', platform: 'mobile', screen: '/criar-conta', ageMs: 0 },
      NOW,
    )

    expect(sent).toEqual([
      {
        name: 'signup_started',
        platform: 'mobile',
        screen: '/criar-conta',
        occurredAt: NOW,
        companyId: null,
        userId: null,
      },
    ])
  })
})

describe('o que o servidor sabe', () => {
  const store: UsageSubject = { companyId: BAKERY, userId: null }

  it('sai sem tela, e pode nao ter pessoa', async () => {
    const { deps, sent } = fakeDestination()

    await recordServerUsageEvent(deps, store, 'invoice_authorized', NOW)

    expect(sent).toEqual([
      { name: 'invoice_authorized', platform: 'server', occurredAt: NOW, ...store },
    ])
  })

  it('respeita o pedido da loja', async () => {
    const { deps, sent } = fakeDestination({ isMeasured: async () => false })

    await recordServerUsageEvent(deps, store, 'sale_completed', NOW)

    expect(sent).toEqual([])
  })

  it('com o banco fora, nao mede e nao derruba quem chamou', async () => {
    const { deps, sent } = fakeDestination({
      isMeasured: () => Promise.reject(new Error('banco fora')),
    })

    await expect(
      recordServerUsageEvent(deps, store, 'sale_completed', NOW),
    ).resolves.toBeUndefined()
    expect(sent).toEqual([])
  })
})
