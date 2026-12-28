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

  it('resposta perdida: a consulta acha a nota que a guarda ainda nao tem — TRI-038', async () => {
    const store = new InMemoryInvoiceStore()
    const emissor = criarEmissorFalsoComGuarda(store, {
      issue: async (_pedido, responder) => {
        await responder()
        throw new Error('a resposta se perdeu')
      },
      consult: (_pedido, responder) => responder(),
      cancel: (_pedido, responder) => responder(),
    })

    await expect(emissor.issue(pedidoValido())).rejects.toThrow('a resposta se perdeu')
    expect(await store.findBySale('empresa-1', 'venda-1')).toBeUndefined()
    expect(await emissor.consult({ companyId: 'empresa-1', saleId: 'venda-1' })).toMatchObject({
      status: 'authorized',
    })
  })

  it('cancelamento sem resposta: a guarda nao sabe, e a consulta conta — NR-441', async () => {
    const store = new InMemoryInvoiceStore()
    let isLost = true
    const issuer = criarEmissorFalsoComGuarda(store, {
      issue: (_request, answer) => answer(),
      consult: (_request, answer) => answer(),
      cancel: async (_request, answer) => {
        const answered = await answer()
        if (isLost) throw new Error('a resposta se perdeu')
        return answered
      },
    })
    const issued = await issuer.issue(pedidoValido())
    if (issued.status !== 'authorized') throw new Error('esperava nota autorizada')
    const cancel = () =>
      issuer.cancel({
        companyId: 'empresa-1',
        accessKey: issued.accessKey,
        reason: 'Venda registrada com o valor errado',
        requestedAt: '2026-09-02T13:10:00.000Z',
      })

    await expect(cancel()).rejects.toThrow('a resposta se perdeu')
    expect(await store.findBySale('empresa-1', 'venda-1')).toBeDefined()

    isLost = false
    expect(await cancel()).toMatchObject({ status: 'rejected', rejection: { code: '573' } })
    expect(await issuer.consult({ companyId: 'empresa-1', saleId: 'venda-1' })).toMatchObject({
      status: 'cancelled',
      protocol: expect.stringMatching(/^FAKE/u),
    })
  })

  it('avisa o desfecho uma vez, e nao a cada vez que o job roda — NR-413', async () => {
    const store = new InMemoryInvoiceStore()
    const desfechos: string[] = []
    const emissor = criarEmissorFalsoComGuarda(store, undefined, (_pedido, { status }) =>
      desfechos.push(status),
    )
    const recusavel = pedidoValido({ items: [itemValido({ cfop: '6102' })] })

    const corrigida = pedidoValido({ saleId: 'venda-2' })

    await emissor.issue(recusavel)
    await emissor.issue(recusavel)
    await Promise.all([emissor.issue(corrigida), emissor.issue(corrigida)])

    expect(desfechos).toEqual(['rejected', 'authorized'])
  })

  it('CFOP de fora do estado e recusado como na SEFAZ', async () => {
    const store = new InMemoryInvoiceStore()
    const emissor = criarEmissorFalsoComGuarda(store)

    const recusada = await emissor.issue(pedidoValido({ items: [itemValido({ cfop: '6102' })] }))
    expect(recusada).toMatchObject({ status: 'rejected', rejection: { code: '725' } })

    /* O mesmo job, reprocessado: a recusa guardada responde. */
    expect(await emissor.issue(pedidoValido())).toEqual(recusada)
  })
})
