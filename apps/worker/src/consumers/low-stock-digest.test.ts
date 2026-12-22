import type { LowStockDigestDeps } from '@na-regua/core'
import { describe, expect, it } from 'vitest'
import { consumirResumoDeEstoque } from './low-stock-digest.js'
import type { ConsumerDeps } from './types.js'

/** So a orquestracao: o que entra no resumo esta em `core/inventory/low-stock-digest.test.ts`. */
function deps(estoqueBaixo: LowStockDigestDeps | undefined, tenants = ['a', 'b', 'c']) {
  return {
    listTenantIds: async () => tenants,
    now: () => new Date('2026-12-22T10:29:00.000Z'),
    estoqueBaixo,
  } as unknown as ConsumerDeps
}

const produto = { id: 'p1', description: 'Cafe', unitOfMeasure: 'un', stock: 1, minStock: 5 }

describe('resumo de estoque baixo — RF-026', () => {
  it('uma loja com problema nao cala as outras, e o job nao falha', async () => {
    const marcadas: string[] = []
    const r = await consumirResumoDeEstoque(
      deps({
        stock: {
          newlyBelowMinimum: async (companyId) => (companyId === 'c' ? [] : [produto, produto]),
          markNotified: async (companyId) => void marcadas.push(companyId),
        },
        recipients: {
          destinatarios: async (id) => ({
            loja: id,
            donos: [{ nome: 'Dona', email: `${id}@x.local` }],
          }),
        },
        email: {
          send: async ({ to }) => {
            if (to.startsWith('a@')) throw new Error('535 senha recusada')
          },
        },
        webUrl: 'https://eibuddy.com.br',
      }),
    )

    expect(r).toEqual({
      outcome: 'digested',
      detalhes: { empresas: 3, avisadas: 1, produtos: 2, falharam: 1 },
    })
    /* A que falhou NAO foi marcada: os produtos dela entram no resumo de amanha. */
    expect(marcadas).toEqual(['b'])
  })

  it('sem banco nao finge que rodou', async () => {
    expect((await consumirResumoDeEstoque(deps(undefined))).outcome).toBe('skipped')
  })
})
