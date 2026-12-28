import type { AuditQueryInput, PlatformAuditLogEntry } from '@na-regua/contracts'
import { describe, expect, it } from 'vitest'
import type { UserId } from '../context.js'
import type { PlatformAuditQueries } from '../ports/audit-trail.js'
import { ATOR_DO_SISTEMA } from '../system-actor.js'
import { listPlatformAuditActors, listPlatformAuditTrail } from './platform-audit.js'

const SUPER = 'a0000000-0000-4000-8000-000000000001' as UserId
const DONO = 'a0000000-0000-4000-8000-000000000002' as UserId

const REGISTRO: PlatformAuditLogEntry = {
  id: 'b0000000-0000-4000-8000-000000000001',
  companyId: 'c0000000-0000-4000-8000-000000000001',
  companyName: 'Loja Centro',
  entity: 'Sale',
  entityId: 'd0000000-0000-4000-8000-000000000001',
  action: 'created',
  actorId: DONO,
  actorName: 'Dona Maria',
  channel: 'app',
  occurredAt: '2026-12-01T12:00:00.000Z',
  before: null,
  after: { total: 1000 },
}

const FILTRO: AuditQueryInput = { actorId: DONO, page: 2, pageSize: 10 }

function cenario() {
  const pedidos: { quem: UserId; filtro?: AuditQueryInput }[] = []
  const queries: PlatformAuditQueries = {
    listActors: async (quem) => {
      pedidos.push({ quem })
      return [
        {
          actorId: DONO,
          actorName: 'Dona Maria',
          entries: 3,
          companies: 2,
          lastActionAt: '2026-12-01T12:00:00.000Z',
        },
      ]
    },
    list: async (quem, filtro) => {
      pedidos.push({ quem, filtro })
      return { entries: [REGISTRO], total: 11 }
    },
  }
  const deps = {
    access: { isPlatformAdmin: async (id: UserId) => id === SUPER },
    queries,
  }
  return { deps, pedidos }
}

describe('auditoria da plataforma — NR-251, DEC-033', () => {
  it('o Super Admin ve quem agiu em todas as lojas', async () => {
    const c = cenario()
    const r = await listPlatformAuditActors(c.deps, SUPER)

    expect(r.actors).toEqual([expect.objectContaining({ actorId: DONO, companies: 2 })])
    /* Quem pede vai junto: o banco confere de novo. */
    expect(c.pedidos).toEqual([{ quem: SUPER }])
  })

  it('a trilha vem com a loja de cada registro e a paginacao do filtro', async () => {
    const c = cenario()
    const r = await listPlatformAuditTrail(c.deps, SUPER, FILTRO)

    expect(r).toEqual({ entries: [REGISTRO], total: 11, page: 2, pageSize: 10 })
    expect(c.pedidos).toEqual([{ quem: SUPER, filtro: FILTRO }])
  })

  it('o que o sistema fez tem nome, na lista e na trilha', async () => {
    const { deps } = cenario()
    const bySystem = { actorId: ATOR_DO_SISTEMA, actorName: null }
    const queries: PlatformAuditQueries = {
      listActors: async () => [
        { ...bySystem, entries: 1, companies: 1, lastActionAt: REGISTRO.occurredAt },
      ],
      list: async () => ({ entries: [{ ...REGISTRO, ...bySystem }], total: 1 }),
    }
    const { actors } = await listPlatformAuditActors({ ...deps, queries }, SUPER)
    const { entries } = await listPlatformAuditTrail({ ...deps, queries }, SUPER, FILTRO)
    expect([actors[0]?.actorName, entries[0]?.actorName]).toEqual([
      'Sistema EiBuddy',
      'Sistema EiBuddy',
    ])
  })

  it('quem nao e Super Admin recebe 403 e o banco nem e consultado', async () => {
    const c = cenario()

    await expect(listPlatformAuditActors(c.deps, DONO)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    await expect(listPlatformAuditTrail(c.deps, DONO, FILTRO)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    expect(c.pedidos).toHaveLength(0)
  })
})
