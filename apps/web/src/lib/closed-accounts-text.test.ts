import {
  usageEventDeletionFailureSchema,
  usageEventDeletionStatusSchema,
  type ClosedAccount,
} from '@na-regua/contracts'
import { describe, expect, it } from 'vitest'
import { actionFor, describeDeletion, FAILURE_GUIDANCE } from './closed-accounts-text'

const NOW = new Date('2026-12-22T18:00:00.000Z')

const account = (
  deletion: Partial<NonNullable<ClosedAccount['deletion']>> | null,
  deletableFrom = '2026-12-22T16:00:00.000Z',
): ClosedAccount => ({
  companyId: '3f0c1c52-5d0f-4c1e-9a55-0d6f6f3a1b01',
  companyName: 'Padaria',
  closedAt: '2026-12-22T15:00:00.000Z',
  deletableFrom,
  deletion: deletion && {
    status: 'queued',
    failure: null,
    requestedAt: '2026-12-22T17:00:00.000Z',
    requestedBy: 'Pessoa do Suporte',
    completedAt: null,
    ...deletion,
  },
})

describe('o que a tela Contas encerradas diz', () => {
  it('cada motivo de falha tem o que fazer', () => {
    for (const failure of usageEventDeletionFailureSchema.options) {
      expect(FAILURE_GUIDANCE[failure], failure).toMatch(/tente de novo|chame/i)
      expect(describeDeletion(account({ status: 'failed', failure }), NOW)).toMatchObject({
        title: 'Não deu para apagar',
        detail: FAILURE_GUIDANCE[failure],
        tone: 'danger',
      })
    }
  })

  it('na fila nao se diz apagado, e so a confirmacao de la se diz', () => {
    const queued = describeDeletion(account({ status: 'queued' }), NOW)
    expect(queued.title).toBe('Na fila para apagar')
    expect(queued.detail).toContain('duas semanas')
    const done = account({ status: 'completed', completedAt: '2026-12-28T12:00:00.000Z' })
    expect(describeDeletion(done, NOW)).toMatchObject({ title: 'Apagados', tone: 'success' })
  })

  it('loja encerrada agora ha pouco diz a partir de quando', () => {
    const recent = account(null, '2026-12-22T18:30:00.000Z')
    expect(describeDeletion(recent, NOW).detail).toContain('Dá para apagar a partir de')
    expect(actionFor(recent, NOW)).toBeNull()
  })

  it('oferece so o que faz sentido em cada estado', () => {
    expect(actionFor(account(null), NOW)).toBe('delete')
    const offered = usageEventDeletionStatusSchema.options.map((status) => [
      status,
      actionFor(account({ status }), NOW),
    ])
    expect(Object.fromEntries(offered)).toEqual({
      requested: 'retry',
      failed: 'retry',
      queued: 'check',
      completed: null,
      nothing_found: null,
    })
  })
})
