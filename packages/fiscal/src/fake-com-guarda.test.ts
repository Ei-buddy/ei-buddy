import { describe, expect, it } from 'vitest'
import { criarEmissorFalsoComGuarda } from './fake-com-guarda.js'
import { itemValido, pedidoValido, verificarContratoDoEmissor } from './invoice-issuer-contract.js'
import { InMemoryInvoiceStore } from './invoice-store.js'

/* A mesma suite do falso de memoria e do emissor real. */
verificarContratoDoEmissor('falso com guarda', () =>
  criarEmissorFalsoComGuarda(new InMemoryInvoiceStore()),
)

describe('emissor falso com guarda — NR-265', () => {
  it('outro processo enxerga a nota: ela esta na guarda, e nao na memoria', async () => {
    const store = new InMemoryInvoiceStore()
    const r = await criarEmissorFalsoComGuarda(store).issue(pedidoValido())
    expect(r.status).toBe('authorized')

    const api = criarEmissorFalsoComGuarda(store)
    expect(await api.consult({ companyId: 'empresa-1', saleId: 'venda-1' })).toEqual(r)
    if (r.status !== 'authorized') return
    const c = await api.cancel({
      companyId: 'empresa-1',
      accessKey: r.accessKey,
      reason: 'Venda registrada com o valor errado',
      requestedAt: '2026-09-02T13:10:00.000Z',
    })
    expect(c.status).toBe('cancelled')
    expect(await store.findBySale('empresa-1', 'venda-1')).toBeUndefined()
  })

  it('avisa o desfecho uma vez, e nao a cada vez que o job roda — NR-413', async () => {
    const store = new InMemoryInvoiceStore()
    const desfechos: string[] = []
    const emissor = criarEmissorFalsoComGuarda(store, undefined, (_pedido, { status }) =>
      desfechos.push(status),
    )
    const recusavel = pedidoValido({ items: [itemValido({ cfop: '6102' })] })

    await emissor.issue(recusavel)
    await emissor.issue(recusavel)
    await store.discardRejected('empresa-1', 'venda-1')
    await Promise.all([emissor.issue(pedidoValido()), emissor.issue(pedidoValido())])

    expect(desfechos).toEqual(['rejected', 'authorized'])
  })

  it('CFOP de fora do estado e recusado como na SEFAZ, e corrigido sai', async () => {
    const store = new InMemoryInvoiceStore()
    const emissor = criarEmissorFalsoComGuarda(store)

    const recusada = await emissor.issue(pedidoValido({ items: [itemValido({ cfop: '6102' })] }))
    expect(recusada).toMatchObject({ status: 'rejected', rejection: { code: '725' } })

    /* O mesmo job, reprocessado: a recusa guardada responde. */
    expect(await emissor.issue(pedidoValido())).toEqual(recusada)

    /* O lojista corrigiu e pediu de novo. */
    await store.discardRejected('empresa-1', 'venda-1')
    expect((await emissor.issue(pedidoValido())).status).toBe('authorized')
  })
})
