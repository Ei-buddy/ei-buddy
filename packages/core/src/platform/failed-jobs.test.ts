import type { CompanyOverview, FailedJob, NomeDeFila } from '@na-regua/contracts'
import { describe, expect, it } from 'vitest'
import { listFailedJobs, resolveFailedJobs } from './failed-jobs.js'

const falha = (over: Partial<Omit<FailedJob, 'companyName'>> = {}) => ({
  queue: 'invoice-issue' as const,
  queueLabel: 'NFC-e: emissão',
  id: 'job-1',
  companyId: 'emp-1',
  reason: 'Focus fora do ar',
  attempts: 5,
  failedAt: '2026-12-22T10:00:00.000Z',
  ...over,
})

function cenario(falhas = [falha()], superAdmin = true) {
  const chamadas: string[] = []
  let leiturasDeLojas = 0
  const vivas = new Set(falhas.map((f) => `${f.queue}/${f.id}`))
  const agir = (verbo: string) => async (fila: NomeDeFila, id: string) => {
    chamadas.push(`${verbo} ${fila}/${id}`)
    return vivas.delete(`${fila}/${id}`)
  }
  return {
    chamadas,
    leituras: () => leiturasDeLojas,
    deps: {
      platformAdmin: {
        isPlatformAdmin: async () => superAdmin,
        listCompanies: async () => {
          leiturasDeLojas += 1
          return [
            { id: 'emp-1', tradeName: null, legalName: 'Mercado Silva LTDA' },
          ] as unknown as CompanyOverview[]
        },
      },
      queues: {
        overview: async () => ({ queues: [], failed: falhas }),
        retry: agir('retry'),
        discard: agir('discard'),
      },
    },
  }
}

describe('fila de descarte — RNF-062', () => {
  it('diz de que loja e cada falha', async () => {
    const c = cenario([falha(), falha({ id: 'job-2', companyId: 'emp-apagada' })])
    const r = await listFailedJobs(c.deps, 'usr-1')
    expect(r.failed.map((f) => f.companyName)).toEqual(['Mercado Silva LTDA', null])
  })

  it('rotina sem loja nao manda ler todas as lojas', async () => {
    const c = cenario([falha({ queue: 'conversation-purge', companyId: null })])
    const r = await listFailedJobs(c.deps, 'usr-1')
    expect(r.failed[0]?.companyName).toBeNull()
    expect(c.leituras()).toBe(0)
  })

  it('tenta de novo e conta o que ja tinha saido da lista', async () => {
    const c = cenario()
    const r = await resolveFailedJobs(c.deps, 'usr-1', {
      action: 'retry',
      jobs: [
        { queue: 'invoice-issue', id: 'job-1' },
        { queue: 'invoice-issue', id: 'ja-resolvido' },
      ],
    })
    expect(r).toEqual({ done: 1, missing: 1 })
    expect(c.chamadas).toEqual(['retry invoice-issue/job-1', 'retry invoice-issue/ja-resolvido'])
  })

  it('descartar nao tenta de novo', async () => {
    const c = cenario()
    await resolveFailedJobs(c.deps, 'usr-1', {
      action: 'discard',
      jobs: [{ queue: 'invoice-issue', id: 'job-1' }],
    })
    expect(c.chamadas).toEqual(['discard invoice-issue/job-1'])
  })

  it('so Super Admin, nas duas', async () => {
    const c = cenario([falha()], false)
    await expect(listFailedJobs(c.deps, 'usr-1')).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(
      resolveFailedJobs(c.deps, 'usr-1', {
        action: 'retry',
        jobs: [{ queue: 'invoice-issue', id: 'job-1' }],
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(c.chamadas).toEqual([])
  })
})
