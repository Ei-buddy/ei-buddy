import { randomUUID } from 'node:crypto'
import type { AmbienteFiscal } from '@na-regua/contracts'
import postgres, { type Sql } from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createChartOfAccountsRepository } from './chart-of-accounts-repository.js'
import { createInvoiceStore } from './invoice-repository.js'
import { createInvoiceXmlArchive } from './invoice-xml-repository.js'
import { migrate } from './migrate.js'
import { createReportRepository } from './report-repository.js'
import {
  createSaleCancellationUnitOfWork,
  createSaleReturnUnitOfWork,
} from './sale-cancellation.js'
import { createSaleHistoryRepository } from './sale-history-repository.js'
import { createServiceInvoiceRepository } from './service-invoice-repository.js'
import { cnpjDeTeste, conectarComoAplicacao, type ConexaoDeAplicacao } from './test-support.js'
import { withTenant } from './tenant.js'

/**
 * O que muda na loja quando o ambiente fiscal vira — NR-264.
 *
 * A mesma venda, lida pelos dois lados: em homologacao ela tem a nota de teste;
 * em producao, nenhuma. Cada leitura que depende de "esta venda tem nota"
 * aparece aqui, porque a virada muda todas ao mesmo tempo.
 */

const DATABASE_URL = process.env.DATABASE_URL
const MIGRATION_URL = process.env.DATABASE_MIGRATION_URL ?? DATABASE_URL
const SP = 'America/Sao_Paulo'

type Nota = {
  readonly tipo: 'nfce' | 'nfse'
  readonly ambiente: AmbienteFiscal
  readonly status: 'authorized' | 'contingency' | 'rejected' | 'processing' | 'cancelled'
}

describe.skipIf(!DATABASE_URL)('ambiente da nota — NR-264', () => {
  let admin: Sql
  let sql: Sql
  let aplicacao: ConexaoDeAplicacao
  let empresa: string
  let numero = 1

  const chave = () => Array.from({ length: 44 }, () => Math.floor(Math.random() * 10)).join('')

  /** Venda de R$ 100 com R$ 6 de imposto previsto, no mes pedido. */
  async function venda(mes: string, notas: readonly Nota[] = []): Promise<string> {
    const id = randomUUID()
    await withTenant(sql, empresa, async (tx) => {
      const n = numero++
      await tx`
        INSERT INTO sales
          (id, company_id, number, status, gross_amount_cents, discount_cents,
           tax_amount_cents, net_amount_cents, created_at)
        VALUES (${id}, ${empresa}, ${n}, 'settled', 10000, 0, 600, 9400,
                ${`${mes}-10T15:00:00Z`})
      `
      for (const nota of notas) {
        if (nota.tipo === 'nfce') {
          const rejeitada = nota.status === 'rejected'
          const emitida = !rejeitada && nota.status !== 'processing'
          await tx`
            INSERT INTO invoices
              (company_id, sale_id, environment, access_key, number, series, status,
               rejection_code, rejection_message, cancelled_at, requested_at)
            VALUES (${empresa}, ${id}, ${nota.ambiente}, ${emitida ? chave() : null},
                    ${emitida ? n : null}, 1, ${nota.status},
                    ${rejeitada ? '539' : null}, ${rejeitada ? 'Recusada' : null},
                    ${nota.status === 'cancelled' ? `${mes}-10T16:00:00Z` : null},
                    ${`${mes}-10T15:00:00Z`})
          `
        } else {
          const autorizada = nota.status === 'authorized'
          await tx`
            INSERT INTO service_invoices
              (company_id, sale_id, environment, status, amount_cents, description,
               requested_at, number, danfse_url, rejection_message)
            VALUES (${empresa}, ${id}, ${nota.ambiente}, ${nota.status}, 10000, '1x Corte',
                    ${`${mes}-10T15:00:00Z`}, ${autorizada ? String(n) : null},
                    ${autorizada ? 'https://nfse.invalid/x.pdf' : null},
                    ${nota.status === 'rejected' ? 'Recusada' : null})
          `
        }
      }
    })
    return id
  }

  beforeAll(async () => {
    const r = await migrate(MIGRATION_URL!)
    expect([...r.aplicadas, ...r.jaEstavam]).toContain('0058_ambiente_da_nota')

    admin = postgres(DATABASE_URL!, { max: 4, onnotice: () => {} })
    aplicacao = await conectarComoAplicacao(admin, DATABASE_URL!)
    sql = aplicacao.sql

    empresa = randomUUID()
    const cnpj = cnpjDeTeste('8')
    await withTenant(
      sql,
      empresa,
      (tx) => tx`
        INSERT INTO companies (id, legal_name, cnpj, email, phone)
        VALUES (${empresa}, 'Loja que virou', ${cnpj}, ${`c@${cnpj}.local`}, '41999990000')
      `,
    )
  }, 60_000)

  afterAll(async () => {
    if (!sql) {
      await admin?.end({ timeout: 5 })
      return
    }
    await withTenant(sql, empresa, async (tx) => {
      await tx`DELETE FROM service_invoices`
      await tx`DELETE FROM invoices`
      await tx`DELETE FROM sales`
      await tx`DELETE FROM companies WHERE id = ${empresa}`
    })
    await aplicacao.encerrar()
    await admin.end({ timeout: 5 })
  })

  const historico = async (ambiente: AmbienteFiscal, saleId: string) =>
    (await createSaleHistoryRepository(sql, SP, ambiente).findById(empresa, saleId))!

  /** O que o DRE deduz de imposto no mes. */
  const impostoNoDre = async (ambiente: AmbienteFiscal, mes: string) => {
    const l = await createChartOfAccountsRepository(sql, SP, ambiente).totalsBetween(
      empresa,
      `${mes}-01`,
      `${mes}-28`,
    )
    return l.filter((x) => x.accountName === 'impostos').reduce((s, x) => s + x.amountCents, 0)
  }

  it('o historico diz qual nota ainda espera a SEFAZ — TRI-043', async () => {
    const waiting = await venda('2027-08', [
      { tipo: 'nfce', ambiente: 'homologacao', status: 'contingency' },
    ])
    const authorized = await venda('2027-08', [
      { tipo: 'nfce', ambiente: 'homologacao', status: 'authorized' },
    ])
    const none = await venda('2027-08', [])

    const isWaiting = async (id: string) =>
      (await historico('homologacao', id)).isInvoiceInContingency
    expect([await isWaiting(waiting), await isWaiting(authorized), await isWaiting(none)]).toEqual([
      true,
      false,
      false,
    ])
  })

  it('a nota de teste some do historico, do relatorio e do DRE quando o ambiente vira', async () => {
    const id = await venda('2027-02', [
      { tipo: 'nfce', ambiente: 'homologacao', status: 'authorized' },
    ])

    const teste = await historico('homologacao', id)
    expect(teste).toMatchObject({
      invoiceEnvironment: 'homologacao',
      taxAmountCents: 600,
      netAmountCents: 9400,
    })
    expect(teste.invoiceNumber).not.toBeNull()

    expect(await historico('producao', id)).toMatchObject({
      invoiceNumber: null,
      invoiceAccessKey: null,
      invoiceEnvironment: null,
      taxAmountCents: 0,
      netAmountCents: 10000,
    })

    const liquido = async (a: AmbienteFiscal) =>
      (
        await createReportRepository(sql, SP, a).revenueByMonth(empresa, '2027-02-01', '2027-02-28')
      ).map((m) => m.netCents)
    expect(await liquido('homologacao')).toEqual([9400])
    expect(await liquido('producao')).toEqual([10000])

    expect(await impostoNoDre('homologacao', '2027-02')).toBe(600)
    expect(await impostoNoDre('producao', '2027-02')).toBe(0)
  })

  it('com nota nos dois ambientes, a venda aparece uma vez, com a nota do ambiente em uso', async () => {
    const id = await venda('2027-03', [
      { tipo: 'nfce', ambiente: 'homologacao', status: 'authorized' },
      { tipo: 'nfce', ambiente: 'producao', status: 'authorized' },
    ])

    const lista = await createSaleHistoryRepository(sql, SP, 'producao').list(empresa, {
      offset: 0,
      limite: 20,
      from: '2027-03-01',
      to: '2027-03-31',
    })
    /* Sem o ambiente no JOIN, a venda viria duas vezes e o total dobraria. */
    expect(lista.vendas.map((v) => v.id)).toEqual([id])
    expect(lista.vendas[0]?.invoiceEnvironment).toBe('producao')
    expect(lista.resumo).toMatchObject({ salesCount: 1, grossCents: 10000, taxCents: 600 })
  })

  it('a NFS-e autorizada tambem traz o imposto da venda; a que processa, ainda nao', async () => {
    const autorizada = await venda('2027-04', [
      { tipo: 'nfse', ambiente: 'producao', status: 'authorized' },
    ])
    const processando = await venda('2027-04', [
      { tipo: 'nfse', ambiente: 'producao', status: 'processing' },
    ])

    expect((await historico('producao', autorizada)).taxAmountCents).toBe(600)
    expect((await historico('producao', processando)).taxAmountCents).toBe(0)
    expect(await impostoNoDre('producao', '2027-04')).toBe(600)
  })

  it('a venda mista, com as duas notas, conta o imposto uma vez so', async () => {
    await venda('2027-05', [
      { tipo: 'nfce', ambiente: 'producao', status: 'authorized' },
      { tipo: 'nfse', ambiente: 'producao', status: 'authorized' },
    ])
    expect(await impostoNoDre('producao', '2027-05')).toBe(600)
  })

  /*
   * A guarda do XML — RNF-037, NR-267. O emissor devolve o endereco do arquivo, e
   * o documento tem de terminar AQUI.
   */
  describe('o XML da nota', () => {
    const c = chave()
    const guarda = () => createInvoiceXmlArchive(sql, 'producao')

    it('o endereco fica pendente ate o documento chegar, e documento nao se troca', async () => {
      const id = await venda('2027-08')
      const store = createInvoiceStore(sql, 'producao')
      await store.save({
        companyId: empresa,
        saleId: id,
        resultado: {
          status: 'authorized',
          accessKey: c,
          number: 900,
          series: 1,
          danfeUrl: 'https://focus.invalid/1.html',
          xml: '/arquivos/900.xml',
          issuedAt: '2027-08-10T15:00:00.000Z',
        },
      })

      expect(await guarda().findBySale(empresa, id, 'nfce')).toMatchObject({
        accessKey: c,
        xml: null,
        pending: { path: '/arquivos/900.xml', event: 'authorization' },
      })
      /* O outro ambiente nao baixa: o arquivo mora em outro servidor. */
      expect(await createInvoiceXmlArchive(sql, 'homologacao').listPending(empresa, 50)).toEqual([])

      const [pendente] = await guarda().listPending(empresa, 50)
      expect(pendente).toMatchObject({ kind: 'nfce', path: '/arquivos/900.xml', accessKey: c })
      await guarda().store(empresa, pendente!, '<nfeProc>original</nfeProc>')
      await guarda().store(empresa, pendente!, '<nfeProc>outro</nfeProc>')

      expect(await guarda().listPending(empresa, 50)).toEqual([])
      expect(await guarda().findBySale(empresa, id, 'nfce')).toEqual({
        accessKey: c,
        xml: '<nfeProc>original</nfeProc>',
        pending: null,
      })

      /* O cancelamento e outro documento, e o da autorizacao continua la. */
      await store.markCancelled(empresa, c, {
        protocol: 'P',
        xml: '/arquivos/900-can.xml',
        cancelledAt: '2027-08-10T15:10:00.000Z',
      })
      const [evento] = await guarda().listPending(empresa, 50)
      expect(evento).toMatchObject({ event: 'cancellation', path: '/arquivos/900-can.xml' })
      await guarda().store(empresa, evento!, '<procEventoNFe/>')
      expect(await guarda().listPending(empresa, 50)).toEqual([])
      expect((await guarda().findBySale(empresa, id, 'nfce'))?.xml).toContain('original')
    })

    it('a NFS-e tambem, com o cancelamento dela', async () => {
      const id = await venda('2027-09')
      const nfse = createServiceInvoiceRepository(sql, 'producao')
      const em = new Date('2027-09-10T15:00:00Z')
      await nfse.open(empresa, id, {
        amountCents: 10000,
        discountCents: 0,
        description: '1x Corte',
        requestedAt: em,
      })
      await nfse.record(
        empresa,
        id,
        {
          status: 'authorized',
          number: '7',
          danfseUrl: 'https://nfse.invalid/x.pdf',
          xmlPath: '/arquivos/7-nfse.xml',
          issuedAt: '2027-09-10T12:00:00-03:00',
        },
        em,
      )
      await nfse.markCancelled(empresa, id, 'Servico nao prestado', em, '/arquivos/7-can.xml')

      const pendentes = await guarda().listPending(empresa, 50)
      expect(pendentes.map((p) => [p.kind, p.event, p.path])).toEqual([
        ['nfse', 'authorization', '/arquivos/7-nfse.xml'],
        ['nfse', 'cancellation', '/arquivos/7-can.xml'],
      ])
      for (const p of pendentes) await guarda().store(empresa, p, `<${p.event}/>`)
      expect((await guarda().findBySale(empresa, id, 'nfse'))?.xml).toBe('<authorization/>')
    })

    it('nota recusada nao tem documento', async () => {
      const id = await venda('2027-10', [
        { tipo: 'nfce', ambiente: 'producao', status: 'rejected' },
      ])
      expect(await guarda().findBySale(empresa, id, 'nfce')).toBeUndefined()
    })
  })

  describe('o que trava o cancelamento e a devolucao da venda', () => {
    const casos: readonly [string, readonly Nota[], boolean][] = [
      ['sem nota', [], false],
      ['NFC-e autorizada', [{ tipo: 'nfce', ambiente: 'producao', status: 'authorized' }], true],
      [
        'NFC-e em contingencia',
        [{ tipo: 'nfce', ambiente: 'producao', status: 'contingency' }],
        true,
      ],
      ['NFC-e cancelada', [{ tipo: 'nfce', ambiente: 'producao', status: 'cancelled' }], false],
      /* Nao ha documento para cancelar: travar aqui deixava a venda sem saida. */
      ['NFC-e rejeitada', [{ tipo: 'nfce', ambiente: 'producao', status: 'rejected' }], false],
      /* Pedida e sem resposta: trava ate alguem saber o que houve — TRI-038. */
      ['NFC-e processando', [{ tipo: 'nfce', ambiente: 'producao', status: 'processing' }], true],
      ['NFS-e autorizada', [{ tipo: 'nfse', ambiente: 'producao', status: 'authorized' }], true],
      ['NFS-e processando', [{ tipo: 'nfse', ambiente: 'producao', status: 'processing' }], true],
      ['NFS-e rejeitada', [{ tipo: 'nfse', ambiente: 'producao', status: 'rejected' }], false],
      ['NFS-e cancelada', [{ tipo: 'nfse', ambiente: 'producao', status: 'cancelled' }], false],
      [
        'so nota de teste',
        [
          { tipo: 'nfce', ambiente: 'homologacao', status: 'authorized' },
          { tipo: 'nfse', ambiente: 'homologacao', status: 'authorized' },
        ],
        false,
      ],
    ]

    it('nota de verdade trava mesmo com o servidor de volta em homologacao', async () => {
      const id = await venda('2027-07', [
        { tipo: 'nfse', ambiente: 'producao', status: 'authorized' },
      ])
      const v = await createSaleCancellationUnitOfWork(sql, 'homologacao').transaction(
        empresa,
        (tx) => tx.findSale(id),
      )
      expect(v?.hasIssuedInvoice).toBe(true)
      /* E o imposto dela continua no DRE: ela existe para o fisco. */
      expect(await impostoNoDre('homologacao', '2027-07')).toBe(600)
    })

    it.each(casos)('%s', async (_nome, notas, trava) => {
      const id = await venda('2027-06', notas)

      const cancelar = await createSaleCancellationUnitOfWork(sql, 'producao').transaction(
        empresa,
        (tx) => tx.findSale(id),
      )
      const devolver = await createSaleReturnUnitOfWork(sql, 'producao').transaction(
        empresa,
        (tx) => tx.findSale(id),
      )
      for (const lida of [cancelar!, devolver!]) {
        expect(lida.hasIssuedInvoice || lida.pendingInvoices.length > 0).toBe(trava)
      }
    })
  })
})
