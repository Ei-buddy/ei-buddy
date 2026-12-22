import type { Role } from '@na-regua/contracts'
import { describe, expect, it } from 'vitest'
import type { ExecutionContext } from '../context.js'
import type { ProdutoAbaixoDoMinimo } from '../ports/low-stock.js'
import { PRODUTOS_NO_RESUMO, sendLowStockDigest } from './low-stock-digest.js'

const AGORA = new Date('2026-12-22T10:29:00.000Z')
const ctx: ExecutionContext = {
  companyId: 'emp-1',
  userId: 'job',
  role: 'owner' as Role,
  channel: 'job',
  requestId: 'low-stock-digest',
  now: AGORA,
}

const produto = (n: number, over: Partial<ProdutoAbaixoDoMinimo> = {}): ProdutoAbaixoDoMinimo => ({
  id: `p${n}`,
  description: `Produto ${n}`,
  unitOfMeasure: 'un',
  stock: 2,
  minStock: 10,
  ...over,
})

function cenario(
  produtos: readonly ProdutoAbaixoDoMinimo[],
  over: { donos?: { nome: string; email: string }[]; quebrados?: string[] } = {},
) {
  const enviados: { to: string; subject: string; text: string }[] = []
  const marcados: string[][] = []
  return {
    enviados,
    marcados,
    deps: {
      stock: {
        newlyBelowMinimum: async () => produtos,
        markNotified: async (_empresa: string, ids: readonly string[]) =>
          void marcados.push([...ids]),
      },
      recipients: {
        destinatarios: async () => ({
          loja: 'Mercado Silva',
          donos: over.donos ?? [{ nome: 'Ana Silva', email: 'ana@x.local' }],
        }),
      },
      email: {
        send: async (m: { to: string; subject: string; text: string }) => {
          if (over.quebrados?.includes(m.to)) throw new Error('caixa cheia')
          enviados.push(m)
        },
      },
      webUrl: 'https://eibuddy.com.br',
    },
  }
}

describe('sendLowStockDigest — US-013, RF-026', () => {
  it('varios produtos viram UM e-mail, com saldo e minimo de cada', async () => {
    const c = cenario([
      produto(1, { description: 'Café 500g', stock: -3, minStock: 5 }),
      produto(2, { description: 'Açúcar', stock: 0, unitOfMeasure: 'kg', minStock: 4 }),
      produto(3, { description: 'Leite' }),
    ])

    const r = await sendLowStockDigest(c.deps, ctx)

    expect(r).toEqual({ desfecho: 'enviado', produtos: 3 })
    expect(c.enviados).toHaveLength(1)
    expect(c.enviados[0]!.subject).toBe('3 produtos abaixo do estoque mínimo na Mercado Silva')
    expect(c.enviados[0]!.text).toContain('Olá, Ana!')
    expect(c.enviados[0]!.text).toContain('- Café 500g: faltam 3 un (vendido sem saldo) (mínimo 5)')
    expect(c.enviados[0]!.text).toContain('- Açúcar: acabou (mínimo 4)')
    expect(c.enviados[0]!.text).toContain('- Leite: 2 un em estoque (mínimo 10)')
    expect(c.enviados[0]!.text).toContain('https://eibuddy.com.br/app/produtos')
    expect(c.marcados).toEqual([['p1', 'p2', 'p3']])
  })

  it('um produto so: o assunto ja diz qual', async () => {
    const c = cenario([produto(1, { description: 'Leite' })])
    await sendLowStockDigest(c.deps, ctx)
    expect(c.enviados[0]!.subject).toBe('Leite está abaixo do estoque mínimo na Mercado Silva')
  })

  it('nada novo, nenhum e-mail', async () => {
    const c = cenario([])
    expect(await sendLowStockDigest(c.deps, ctx)).toEqual({ desfecho: 'nada-novo', produtos: 0 })
    expect(c.enviados).toEqual([])
  })

  it('lista longa e cortada com a conta do que sobrou, e TODOS ficam marcados', async () => {
    const total = PRODUTOS_NO_RESUMO + 12
    const c = cenario(Array.from({ length: total }, (_, i) => produto(i)))
    await sendLowStockDigest(c.deps, ctx)
    expect(c.enviados[0]!.text.match(/^- Produto/gm)).toHaveLength(PRODUTOS_NO_RESUMO)
    expect(c.enviados[0]!.text).toContain('- e mais 12')
    expect(c.marcados[0]).toHaveLength(total)
  })

  it('um socio com e-mail quebrado nao repete o resumo ao outro', async () => {
    const donos = [
      { nome: 'Ana', email: 'ana@x.local' },
      { nome: 'Beto', email: 'beto@x.local' },
    ]
    const c = cenario([produto(1)], { donos, quebrados: ['ana@x.local'] })
    expect((await sendLowStockDigest(c.deps, ctx)).desfecho).toBe('enviado')
    expect(c.marcados).toHaveLength(1)
  })

  it('nenhum e-mail saiu: lanca e nao marca, para amanha tentar de novo', async () => {
    const c = cenario([produto(1)], { quebrados: ['ana@x.local'] })
    await expect(sendLowStockDigest(c.deps, ctx)).rejects.toThrow('caixa cheia')
    expect(c.marcados).toEqual([])
  })

  it('loja sem dono ativo nao marca', async () => {
    const c = cenario([produto(1)], { donos: [] })
    expect((await sendLowStockDigest(c.deps, ctx)).desfecho).toBe('sem-dono')
    expect(c.marcados).toEqual([])
  })
})
