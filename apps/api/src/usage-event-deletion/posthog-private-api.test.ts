import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  FAKE_DELETION_KEY,
  FAKE_PROJECT_ID,
  startFakePrivateApi,
  type FakePrivateApi,
} from './fake-posthog-private-api.js'
import {
  createPostHogEventStore,
  posthogDeletionOffReason,
  type PostHogDeletionConfig,
} from './posthog-private-api.js'

/** O que pedimos a api privada do PostHog, contra um servidor nosso — NR-416. */

const BAKERY = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b01'
const MARKET = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b02'

let posthog: FakePrivateApi
let logged: string[]

const storeWith = (over: Partial<PostHogDeletionConfig> = {}) =>
  createPostHogEventStore({
    key: FAKE_DELETION_KEY,
    projectId: FAKE_PROJECT_ID,
    host: posthog.host,
    environment: 'test',
    timeoutMs: 300,
    outgoing: { lastDeliveryOf: async () => undefined },
    log: (message, fields) => logged.push(`${message} ${JSON.stringify(fields)}`),
    ...over,
  })

beforeEach(async () => {
  posthog = await startFakePrivateApi()
  logged = []
  posthog.store([BAKERY], 3)
  posthog.store([MARKET], 5)
})
afterEach(() => posthog.stop())

describe('apagar os eventos de uma loja', () => {
  it('so os dela somem, e da para saber quando terminou', async () => {
    const store = storeWith()
    const profile = await store.findProfile(BAKERY)
    expect(profile).toEqual({ id: expect.any(String), isOnlyThisCompany: true })

    await store.deleteEvents(BAKERY)
    expect([posthog.profilesOf(BAKERY), posthog.profilesOf(MARKET)]).toEqual([0, 1])
    expect(await store.deletionStatus(profile!.id)).toBe('pending')

    posthog.runWeekendBatch()
    expect(await store.deletionStatus(profile!.id)).toBe('completed')
    expect(posthog.eventCount()).toBe(5)
    expect(await store.findProfile(BAKERY)).toBeUndefined()
  })

  it('perfil com mais de um identificador e dito como tal', async () => {
    const other = '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b03'
    posthog.store([other, 'outro-identificador'], 1)
    expect(await storeWith().findProfile(other)).toMatchObject({ isOnlyThisCompany: false })
  })

  it.each(['', ' ', '*', 'undefined', `${BAKERY},${MARKET}`])(
    'identificador que nao e uuid (%j) nem sai daqui',
    async (id) => {
      await expect(storeWith().findProfile(id)).rejects.toThrow()
      await expect(storeWith().deleteEvents(id)).rejects.toThrow()
      expect(posthog.requests).toEqual([])
      expect(posthog.profilesOf(MARKET)).toBe(1)
    },
  )

  it('resposta com o perfil de outra loja e recusada, e nada e apagado', async () => {
    posthog.answerWith({
      status: 200,
      body: { results: [{ uuid: MARKET, distinct_ids: [MARKET] }] },
    })
    await expect(storeWith().findProfile(BAKERY)).rejects.toMatchObject({
      reason: 'unexpected_answer',
    })
  })

  it('perfil sem exclusao pedida nao passa por apagado', async () => {
    expect(await storeWith().deletionStatus(MARKET)).toBe('unknown')
  })
})

describe('quando da errado', () => {
  const accepted = {
    persons_found: 1,
    events_queued_for_deletion: true,
    deletion_errors: [] as unknown[],
  }
  it.each([
    [{ status: 401, body: {} }, 'unauthorized'],
    [{ status: 403, body: {} }, 'unauthorized'],
    [{ status: 404, body: {} }, 'project_not_found'],
    [{ status: 429, body: {} }, 'unavailable'],
    [{ status: 500, body: {} }, 'unavailable'],
    [{ status: 400, body: {} }, 'unexpected_answer'],
    [{ status: 202, body: 'oi' }, 'unexpected_answer'],
    [{ status: 202, body: { ...accepted, deletion_errors: [{ step: 'x' }] } }, 'unexpected_answer'],
    [
      { status: 202, body: { ...accepted, events_queued_for_deletion: false } },
      'unexpected_answer',
    ],
    ['hang' as const, 'unavailable'],
    ['redirect' as const, 'unavailable'],
  ])('%j vira %s', async (answer, reason) => {
    posthog.answerWith(answer)
    await expect(storeWith().deleteEvents(BAKERY)).rejects.toMatchObject({ reason })
  })

  it('nem o erro nem o log levam a chave ou o que o PostHog respondeu', async () => {
    posthog.answerWith({ status: 401, body: { detail: `a chave ${FAKE_DELETION_KEY} venceu` } })
    const error = await storeWith()
      .findProfile(BAKERY)
      .catch((e: unknown) => e)

    expect(logged.join()).toContain('401')
    const said = [...logged, String(error), JSON.stringify(error), String((error as Error).stack)]
    expect(said.join('\n')).not.toMatch(/phx_|venceu/)
  })

  it('evento que nao saiu da fila adia a exclusao', async () => {
    const outgoing = {
      lastDeliveryOf: async () => {
        throw new Error('na fila')
      },
    }
    await expect(storeWith({ outgoing }).lastDeliveryOf(BAKERY)).rejects.toMatchObject({
      reason: 'events_in_transit',
    })
  })
})

describe('o que precisa estar configurado', () => {
  const production = {
    key: FAKE_DELETION_KEY,
    projectId: FAKE_PROJECT_ID,
    host: undefined,
    environment: 'production',
  }

  it('chave pessoal e numero do projeto bastam, e o endereco e o da Uniao Europeia', () => {
    expect(posthogDeletionOffReason(production)).toBeUndefined()
  })

  it.each([
    [{ key: undefined }, 'POSTHOG_DELETION_KEY ausente'],
    [{ key: 'phc_chave0de0envio0do0projeto' }, 'POSTHOG_DELETION_KEY fora do formato'],
    [{ key: `${FAKE_DELETION_KEY}\r\nX: 1` }, 'POSTHOG_DELETION_KEY fora do formato'],
    [{ projectId: undefined }, 'POSTHOG_PROJECT_ID'],
    [{ projectId: '../42' }, 'POSTHOG_PROJECT_ID'],
    [{ projectId: '@current' }, 'POSTHOG_PROJECT_ID'],
    [{ host: 'http://127.0.0.1:9999' }, 'POSTHOG_HOST'],
    [{ host: 'https://us.i.posthog.com', environment: 'dev' }, 'POSTHOG_HOST'],
  ])('%j desliga, sem repetir a chave', async (over, reason) => {
    const said = posthogDeletionOffReason({ ...production, ...over })
    expect(said).toContain(reason)
    expect(said).not.toContain(FAKE_DELETION_KEY)

    const store = storeWith({ ...production, ...over })
    expect(store.isConfigured).toBe(false)
    await expect(store.deleteEvents(BAKERY)).rejects.toThrow()
    expect(posthog.requests).toEqual([])
  })
})
