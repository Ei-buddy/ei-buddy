import type { AnnouncedPolicyChange } from '@na-regua/contracts'
import { describe, expect, it } from 'vitest'
import { InMemoryUserDirectory } from '../auth/fakes.js'
import { InMemoryPolicyNoticeViews } from './fakes.js'
import {
  pendingPolicyChange,
  recordPolicyChangeSeen,
  type PolicyChangeNoticeDeps,
} from './policy-change-notice.js'

/** O aviso de que a politica vai mudar, antes de valer — NR-415, FR-034. */

const CHANGE: AnnouncedPolicyChange = {
  version: '2027-01-15',
  summary: 'O prazo dos registros de uso muda.',
  details: ['Os registros de uso passam a ficar por seis meses.'],
}
const NOTICE = { change: { version: CHANGE.version, summary: CHANGE.summary } }
const NOTHING = { change: null }

const BEFORE = new Date('2027-01-10T12:00:00Z')

function scenario(announcedPolicyChange: AnnouncedPolicyChange | null = CHANGE) {
  const users = new InMemoryUserDirectory()
  const policyNoticeViews = new InMemoryPolicyNoticeViews()
  const deps: PolicyChangeNoticeDeps = { users, policyNoticeViews, announcedPolicyChange }
  const ana = users.adicionarUsuario({ name: 'Ana' }).id
  users.adicionarVinculo({ companyId: 'loja-1', userId: ana, role: 'owner' })
  users.adicionarVinculo({ companyId: 'loja-2', userId: ana, role: 'owner' })
  return { deps, users, views: policyNoticeViews, ana }
}

describe('aviso de mudanca da politica', () => {
  it('sem mudanca anunciada, nada aparece e nada se registra', async () => {
    const { deps, views, ana } = scenario(null)
    const viewer = { userId: ana, companyId: 'loja-1' }

    expect(await pendingPolicyChange(deps, viewer, BEFORE)).toEqual(NOTHING)
    expect(await recordPolicyChangeSeen(deps, viewer, CHANGE.version, BEFORE)).toEqual(NOTHING)
    expect(views.seen).toEqual([])
  })

  it('aparece ate a pessoa ver, e some nas duas lojas dela', async () => {
    const { deps, ana } = scenario()
    const inOne = { userId: ana, companyId: 'loja-1' }
    const inTwo = { userId: ana, companyId: 'loja-2' }

    expect(await pendingPolicyChange(deps, inOne, BEFORE)).toEqual(NOTICE)
    /* Aparecer nao e ver: sem o "entendi", continua. */
    expect(await pendingPolicyChange(deps, inOne, BEFORE)).toEqual(NOTICE)

    expect(await recordPolicyChangeSeen(deps, inOne, CHANGE.version, BEFORE)).toEqual(NOTHING)
    expect(await pendingPolicyChange(deps, inOne, BEFORE)).toEqual(NOTHING)
    expect(await pendingPolicyChange(deps, inTwo, BEFORE)).toEqual(NOTHING)
  })

  it('o visto de uma pessoa nao vale pela outra da mesma loja', async () => {
    const { deps, users, ana } = scenario()
    const bia = users.adicionarUsuario({ name: 'Bia' }).id
    users.adicionarVinculo({ companyId: 'loja-1', userId: bia, role: 'staff' })

    await recordPolicyChangeSeen(deps, { userId: ana, companyId: 'loja-1' }, CHANGE.version, BEFORE)

    expect(await pendingPolicyChange(deps, { userId: bia, companyId: 'loja-1' }, BEFORE)).toEqual(
      NOTICE,
    )
  })

  it('quem ainda nao escolheu loja tambem e avisado', async () => {
    const { deps, ana } = scenario()

    expect(await pendingPolicyChange(deps, { userId: ana, companyId: null }, BEFORE)).toEqual(
      NOTICE,
    )
  })

  it('para no dia em que passa a valer, no fuso de Brasilia', async () => {
    const { deps, views, ana } = scenario()
    const viewer = { userId: ana, companyId: 'loja-1' }
    /* 23h59 do dia 14 e 0h do dia 15, em Brasilia. */
    const lastMinute = new Date('2027-01-15T02:59:00Z')
    const effective = new Date('2027-01-15T03:00:00Z')

    expect(await pendingPolicyChange(deps, viewer, lastMinute)).toEqual(NOTICE)
    expect(await pendingPolicyChange(deps, viewer, effective)).toEqual(NOTHING)
    /* Tocar no aviso velho, na tela aberta desde ontem, nao vira prova de aviso previo. */
    await recordPolicyChangeSeen(deps, viewer, CHANGE.version, effective)
    expect(views.seen).toEqual([])
  })

  it('o anuncio que mudou com a tela aberta aparece, em vez de contar como visto', async () => {
    const { deps, views, ana } = scenario()
    const viewer = { userId: ana, companyId: 'loja-1' }

    expect(await recordPolicyChangeSeen(deps, viewer, '2027-01-08', BEFORE)).toEqual(NOTICE)
    expect(views.seen).toEqual([])
  })

  it('a versao seguinte avisa de novo quem ja viu a anterior', async () => {
    const { deps, ana } = scenario()
    const viewer = { userId: ana, companyId: 'loja-1' }
    await recordPolicyChangeSeen(deps, viewer, CHANGE.version, BEFORE)

    const next = { ...deps, announcedPolicyChange: { ...CHANGE, version: '2027-06-01' } }

    expect((await pendingPolicyChange(next, viewer, BEFORE)).change?.version).toBe('2027-06-01')
  })

  it('Super Admin na loja de outra pessoa nao ve nem registra', async () => {
    const { deps, users, views } = scenario()
    const admin = users.adicionarUsuario({ name: 'Pessoa da Plataforma' }).id
    const inside = { userId: admin, companyId: 'loja-1' }

    expect(await pendingPolicyChange(deps, inside, BEFORE)).toEqual(NOTHING)
    expect(await recordPolicyChangeSeen(deps, inside, CHANGE.version, BEFORE)).toEqual(NOTHING)
    expect(views.seen).toEqual([])
  })
})
