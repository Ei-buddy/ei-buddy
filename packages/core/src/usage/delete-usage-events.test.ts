import type { UsageEventDeletionFailure } from '@na-regua/contracts'
import { describe, expect, it } from 'vitest'
import {
  UsageEventStoreError,
  type ClosedAccountRecord,
  type StoredDeletionStatus,
  type UsageEventDeletionLog,
  type UsageEventStore,
} from '../ports/usage-event-deletion.js'
import {
  checkUsageEventDeletion,
  deleteUsageEvents,
  listClosedAccounts,
} from './delete-usage-events.js'

const BAKERY = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b01'
const MARKET = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b02'
const ADMIN = 'super-admin'
const CLOSED_AT = new Date('2026-12-22T15:00:00.000Z')
const NOW = new Date('2026-12-22T18:00:00.000Z')

type Profile = { id: string; companies: string[]; events: number }

/** O servico de medicao: varias lojas, e a exclusao que so termina no fim de semana. */
function fakeStore(profiles: Profile[]) {
  const deletions = new Map<string, StoredDeletionStatus>()
  const store = {
    isConfigured: true,
    failWith: undefined as UsageEventDeletionFailure | undefined,
    /** A resposta se perde DEPOIS de o pedido ser aceito la. */
    losesAnswer: false,
    lastDelivery: undefined as Date | undefined,
    profiles,
    finishBatch: () => deletions.forEach((_, id) => deletions.set(id, 'completed')),
    asks: 0,
  }
  const reach = () => {
    store.asks += 1
    if (store.failWith !== undefined) throw new UsageEventStoreError(store.failWith)
  }
  const port: UsageEventStore = {
    get isConfigured() {
      return store.isConfigured
    },
    lastDeliveryOf: async () => store.lastDelivery,
    findProfile: async (companyId) => {
      reach()
      const found = store.profiles.find((p) => p.companies.includes(companyId))
      return found && { id: found.id, isOnlyThisCompany: found.companies.length === 1 }
    },
    deleteEvents: async (companyId) => {
      reach()
      const [gone] = store.profiles.filter((p) => p.companies.includes(companyId))
      store.profiles = store.profiles.filter((p) => p !== gone)
      if (gone) deletions.set(gone.id, 'pending')
      if (store.losesAnswer) throw new UsageEventStoreError('unavailable')
    },
    deletionStatus: async (id) => {
      reach()
      return deletions.get(id) ?? 'unknown'
    },
  }
  return Object.assign(store, { port })
}

/** O registro dos pedidos, com a trilha que o banco grava junto. */
function fakeLog(closedAt: Date | null) {
  const accounts = new Map<string, ClosedAccountRecord>(
    [BAKERY, MARKET].map((companyId) => [
      companyId,
      { companyId, companyName: `Loja ${companyId.at(-1)}`, closedAt, deletion: null },
    ]),
  )
  const trail: string[] = []
  const update = (id: string, deletion: Partial<NonNullable<ClosedAccountRecord['deletion']>>) => {
    const account = accounts.get(id)!
    const empty = {
      status: 'requested' as const,
      failure: null,
      profileId: null,
      requestedBy: ADMIN,
      requestedAt: NOW,
      completedAt: null,
    }
    accounts.set(id, { ...account, deletion: { ...empty, ...account.deletion, ...deletion } })
  }
  const port: UsageEventDeletionLog = {
    listClosed: async () => [...accounts.values()].filter((a) => a.closedAt !== null),
    find: async (_, id) => accounts.get(id),
    start: async (by, id) => {
      trail.push(`${by} pediu ${id}`)
      update(id, { status: 'requested', failure: null, completedAt: null })
    },
    finish: async (by, id, outcome) => {
      const failure = outcome.status === 'failed' ? outcome.failure : null
      trail.push([by, outcome.status, failure].filter(Boolean).join(' '))
      update(id, {
        status: outcome.status,
        failure,
        ...(outcome.profileId === undefined ? {} : { profileId: outcome.profileId }),
        completedAt: outcome.status === 'completed' ? NOW : null,
      })
    },
  }
  return { port, trail }
}

function setup({
  closedAt = CLOSED_AT as Date | null,
  profiles = undefined as Profile[] | undefined,
} = {}) {
  const store = fakeStore(
    profiles ?? [
      { id: 'perfil-padaria', companies: [BAKERY], events: 3 },
      { id: 'perfil-mercado', companies: [MARKET], events: 5 },
    ],
  )
  const log = fakeLog(closedAt)
  const deps = {
    platformAdmin: { isPlatformAdmin: async (userId: string) => userId === ADMIN },
    usageEventDeletions: log.port,
    usageEventStore: store.port,
  }
  return {
    store,
    trail: log.trail,
    list: (by = ADMIN) => listClosedAccounts(deps, by),
    remove: (companyId = BAKERY, by = ADMIN, now = NOW) =>
      deleteUsageEvents(deps, by, companyId, now),
    check: (by = ADMIN) => checkUsageEventDeletion(deps, by, BAKERY),
  }
}

describe('apagar os eventos de uso da loja encerrada — FR-037', () => {
  it('some so a loja escolhida, com o pedido e o resultado na trilha', async () => {
    const s = setup()
    const account = await s.remove()

    expect(account).toMatchObject({ companyId: BAKERY, deletion: { status: 'queued' } })
    expect(s.store.profiles.map((p) => p.companies)).toEqual([[MARKET]])
    expect(s.trail).toEqual([`${ADMIN} pediu ${BAKERY}`, `${ADMIN} queued`])
  })

  it('loja que nunca teve evento e sucesso', async () => {
    const s = setup({ profiles: [{ id: 'perfil-mercado', companies: [MARKET], events: 5 }] })
    expect((await s.remove()).deletion).toMatchObject({ status: 'nothing_found', failure: null })
    expect(s.store.profiles).toHaveLength(1)
  })

  it('perfil que responde por duas lojas nao e apagado', async () => {
    const s = setup({ profiles: [{ id: 'junto', companies: [BAKERY, MARKET], events: 8 }] })
    expect((await s.remove()).deletion).toMatchObject({
      status: 'failed',
      failure: 'shared_profile',
    })
    expect(s.store.profiles).toHaveLength(1)
  })

  it('a falha fica visivel e na trilha, e tentar de novo resolve', async () => {
    const s = setup()
    s.store.failWith = 'unavailable'
    await s.remove()
    expect((await s.list()).accounts[0]?.deletion).toMatchObject({
      status: 'failed',
      failure: 'unavailable',
      requestedBy: ADMIN,
    })
    expect(s.trail).toEqual([`${ADMIN} pediu ${BAKERY}`, `${ADMIN} failed unavailable`])

    s.store.failWith = undefined
    expect((await s.remove()).deletion).toMatchObject({ status: 'queued', failure: null })
  })

  it('a resposta que se perdeu depois do pedido aceito nao vira "nunca teve evento"', async () => {
    const s = setup()
    s.store.losesAnswer = true
    expect((await s.remove()).deletion).toMatchObject({ status: 'failed' })

    s.store.losesAnswer = false
    expect((await s.remove()).deletion).toMatchObject({ status: 'queued' })
  })

  it('repetir depois de aceito nao apaga mais nada nem perde o estado', async () => {
    const s = setup()
    await s.remove()
    expect((await s.remove()).deletion).toMatchObject({ status: 'queued' })
    expect(s.store.profiles.map((p) => p.companies)).toEqual([[MARKET]])
  })

  it('erro que nao e do servico de medicao nao vira falha dele', async () => {
    const s = setup()
    s.store.port.findProfile = async () => {
      throw new TypeError('defeito nosso')
    }
    await expect(s.remove()).rejects.toThrow('defeito nosso')
  })
})

describe('quando ainda pode haver evento a caminho', () => {
  it('loja encerrada ha menos de uma hora espera, e a lista diz ate quando', async () => {
    const s = setup()
    const early = new Date(CLOSED_AT.getTime() + 59 * 60_000)
    await expect(s.remove(BAKERY, ADMIN, early)).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(s.store.asks).toBe(0)
    expect((await s.list()).accounts[0]?.deletableFrom).toBe('2026-12-22T16:00:00.000Z')

    const later = new Date(CLOSED_AT.getTime() + 60 * 60_000)
    expect((await s.remove(BAKERY, ADMIN, later)).deletion?.status).toBe('queued')
  })

  it('evento que so agora saiu da fila adia o pedido, e nada e apagado', async () => {
    const s = setup()
    s.store.lastDelivery = new Date(NOW.getTime() - 1_000)
    expect((await s.remove()).deletion).toMatchObject({
      status: 'failed',
      failure: 'events_in_transit',
    })
    expect(s.store.profiles).toHaveLength(2)

    const later = new Date(NOW.getTime() + 60 * 60_000)
    expect((await s.remove(BAKERY, ADMIN, later)).deletion).toMatchObject({ status: 'queued' })
  })
})

describe('conferir se terminou', () => {
  it('continua na fila ate o PostHog confirmar, e so a mudanca vai para a trilha', async () => {
    const s = setup()
    await s.remove()
    expect((await s.check()).deletion).toMatchObject({ status: 'queued', completedAt: null })
    expect(s.trail).toHaveLength(2)

    s.store.finishBatch()
    expect((await s.check()).deletion).toMatchObject({
      status: 'completed',
      completedAt: NOW.toISOString(),
    })
    expect(s.trail.at(-1)).toBe(`${ADMIN} completed`)
  })

  it('PostHog fora na conferencia nao desfaz o pedido', async () => {
    const s = setup()
    await s.remove()
    s.store.failWith = 'unavailable'
    await expect(s.check()).rejects.toMatchObject({
      code: 'CONFLICT',
      message: expect.stringContaining('continua registrado'),
    })
    expect((await s.list()).accounts[0]?.deletion?.status).toBe('queued')
  })

  it('sem pedido na fila, nao ha o que conferir', async () => {
    await expect(setup().check()).rejects.toMatchObject({ code: 'CONFLICT' })
  })
})

describe('quem pode, e o que se recusa', () => {
  it('so Super Admin ve, apaga e confere', async () => {
    const s = setup()
    const forbidden = { code: 'FORBIDDEN' }
    await expect(s.list('dona')).rejects.toMatchObject(forbidden)
    await expect(s.remove(BAKERY, 'dona')).rejects.toMatchObject(forbidden)
    await expect(s.check('dona')).rejects.toMatchObject(forbidden)
    expect([s.store.asks, s.trail]).toEqual([0, []])
  })

  it('loja aberta, ou que nao existe, nao chega ao PostHog', async () => {
    const open = setup({ closedAt: null })
    await expect(open.remove()).rejects.toMatchObject({ code: 'CONFLICT' })
    await expect(open.remove('outra')).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect([open.store.asks, open.trail]).toEqual([0, []])
  })

  it('sem a chave, a lista abre e o pedido diz o que falta', async () => {
    const s = setup()
    s.store.isConfigured = false
    expect(await s.list()).toMatchObject({ isDeletionConfigured: false, accounts: [{}, {}] })
    await expect(s.remove()).rejects.toMatchObject({
      code: 'CONFLICT',
      message: expect.stringContaining('não está configurada'),
    })
    expect(s.trail).toEqual([])
  })
})
