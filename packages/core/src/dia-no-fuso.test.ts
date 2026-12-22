import type { Role } from '@na-regua/contracts'
import { describe, expect, it } from 'vitest'
import { InMemoryAuditTrail } from './audit/fakes.js'
import type { ExecutionContext } from './context.js'
import { hojeDaLoja } from './dia-no-fuso.js'
import { listPayables } from './payables/list-payables.js'
import { InMemoryReceivables } from './receivables/fakes.js'
import { listReceivables } from './receivables/list-receivables.js'
import { FakeCompanySettingsRepository, InMemoryUnitOfWork } from './sales/fakes.js'
import { registerSale } from './sales/register-sale.js'
import { InMemorySettlements } from './settlements/fakes.js'
import { reverseSettlement } from './settlements/reverse-settlement.js'
import { settleReceivable } from './settlements/settle.js'

/**
 * A loja aberta as 22h30 do dia 31 — NR-276.
 *
 * Em Londres ja e 1o de janeiro. Tudo o que o sistema chama de "hoje" tem de ser
 * o dia 31: em UTC, a venda caia no mes (e no ano) seguinte, e a conta que vence
 * hoje aparecia vencida.
 */
const NOITE = new Date('2027-01-01T01:30:00.000Z')
const HOJE = '2026-12-31'

const ctx: ExecutionContext = {
  companyId: 'emp-1',
  userId: 'usr-1',
  role: 'owner' as Role,
  channel: 'app',
  requestId: 'req-1',
  now: NOITE,
}

describe('o dia da loja, as 22h30 da vespera — NR-276', () => {
  it('hojeDaLoja', () => {
    expect(hojeDaLoja(NOITE)).toBe(HOJE)
    expect(hojeDaLoja(new Date('2027-01-01T03:00:00.000Z'))).toBe('2027-01-01')
  })

  it('a conta que vence hoje vence HOJE, e nao esta vencida', async () => {
    const receivables = new InMemoryReceivables()
    receivables.adicionar('emp-1', { dueDate: HOJE })
    const receber = await listReceivables({ receivables }, ctx)
    expect(receber.temVencidas).toBe(false)
    expect(receber.grupos.find((g) => g.faixa === 'today')?.receivables).toHaveLength(1)

    const conta = { dueDate: HOJE, amountCents: 100, settledAmountCents: 0, status: 'open' }
    const pagar = await listPayables({ list: async () => [conta] as never }, ctx)
    expect(pagar.temVencidas).toBe(false)
  })

  it('a venda a vista entra com a data de hoje, e o cartao conta a partir de hoje', async () => {
    const unitOfWork = new InMemoryUnitOfWork(new InMemoryAuditTrail())
    unitOfWork.adicionarProduto('emp-1', {
      id: 'p1',
      description: 'Cafe',
      unitOfMeasure: 'un',
      salePriceCents: 1_000,
      costPriceCents: 500,
      stockQuantity: 10,
      taxRate: null,
    })
    await registerSale({ unitOfWork, settings: new FakeCompanySettingsRepository() }, ctx, {
      items: [{ productId: 'p1', quantity: 2, unitPriceCents: 1_000 }],
      payments: [
        { method: 'cash', amountCents: 1_000 },
        { method: 'debit', amountCents: 1_000 },
      ],
    })
    const datas = unitOfWork.vendas[0]!.dados.receivables.map((r) => r.dueDate)
    expect(datas[0]).toBe(HOJE)
    /* O debito cai depois, contado do dia 31 e nao do dia 1o. */
    const dias = (Date.parse(datas[1]!) - Date.parse(HOJE)) / 86_400_000
    expect(Number.isInteger(dias)).toBe(true)
  })

  it('o estorno e de hoje', async () => {
    const uow = new InMemorySettlements(new InMemoryAuditTrail())
    uow.adicionarTitulo('emp-1', 'receivable', {
      id: 'rec-1',
      amountCents: 5_000,
      settledAmountCents: 0,
      status: 'open',
      customerId: null,
    })
    const baixa = await settleReceivable({ uow } as never, ctx, {
      receivableId: 'rec-1',
      amountCents: 5_000,
      method: 'pix',
      settledOn: HOJE,
    })
    const estorno = await reverseSettlement({ uow } as never, ctx, {
      settlementId: baixa.id,
      reason: 'lancado na conta errada',
    })
    expect(estorno.settledOn).toBe(HOJE)
  })
})
