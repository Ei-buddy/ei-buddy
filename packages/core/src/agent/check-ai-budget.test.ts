import { describe, expect, it } from 'vitest'
import type { ExecutionContext } from '../context.js'
import type { AiMonthlyUsage } from '../ports/ai-turns.js'
import { checkAiBudget } from './check-ai-budget.js'

const ctx: ExecutionContext = {
  companyId: 'emp-A',
  userId: 'user-A',
  role: 'owner',
  channel: 'whatsapp',
  requestId: 'req-1',
  now: new Date('2026-12-22T12:00:00.000Z'),
}

/** So a loja e o instante do contexto tem consumo: outro valor devolve zero. */
function conferir(monthlyBudgetUsdCents: number, usage: Partial<AiMonthlyUsage>) {
  return checkAiBudget(
    {
      monthlyBudgetUsdCents,
      aiTurns: {
        monthlyUsage: async (companyId, at) => ({
          costUsdMicros: 0,
          unpricedTurns: 0,
          ...(companyId === ctx.companyId && at === ctx.now ? usage : {}),
        }),
      },
    },
    ctx,
  )
}

describe('checkAiBudget', () => {
  it.each([
    [19_999, false],
    [20_000, true],
    [20_001, true],
  ])('teto de 2 centavos de dolar com %i milionesimos gastos: %s', async (costUsdMicros, over) => {
    expect((await conferir(2, { costUsdMicros })).isExceeded).toBe(over)
  })

  it('consumo sem preco e informado, e nao conta como gasto', async () => {
    expect(await conferir(1, { unpricedTurns: 5_000 })).toEqual({
      isExceeded: false,
      unpricedTurns: 5_000,
    })
  })
})
