import { randomInt, randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'
import {
  A1_MODERNO_ATE_2099,
  SENHA_DOS_CERTIFICADOS_DE_TESTE,
} from '../../apps/api/src/certificados-de-teste'
import { aceitarCookies, lojaNova } from '../../e2e/apoio'
import { createInvoiceStore } from '../../packages/db/src/invoice-repository'
import { createServiceInvoiceRepository } from '../../packages/db/src/service-invoice-repository'
import { withTenant } from '../../packages/db/src/tenant'
import { expect } from '../campaign'
import { openDatabase, query } from '../database'

/**
 * O que a jornada da nota usa: a loja que pode emitir, a venda, os estados que a
 * campanha nao consegue provocar e o que ficou gravado. Nao e `*.spec.ts` para o
 * Playwright nao rodar como teste.
 */
export const COMMODITY = 'Pomada Campanha'
export const SERVICE = 'Corte Campanha'

/** 06.01.01 — barbearia e cabeleireiros. */
export const SERVICE_CODE = '060101'

/* -------------------------------------------------------------------------- */
/* Preparo pela api                                                           */
/* -------------------------------------------------------------------------- */

export type Store = { cnpj: string; email: string; companyId: string }

/** Loja com certificado A1 de teste e endereco, pronta para NFC-e e NFS-e. */
export async function newIssuer(
  page: Page,
  { serviceCode = SERVICE_CODE }: { serviceCode?: string | null } = {},
): Promise<Store> {
  const { cnpj } = await lojaNova(page.request)
  const certificate = await page.request.put('/api/empresa/credenciais-fiscais', {
    data: {
      certificateBase64: A1_MODERNO_ATE_2099,
      certificatePassword: SENHA_DOS_CERTIFICADOS_DE_TESTE,
    },
  })
  expect(certificate.ok(), await certificate.text()).toBe(true)
  await updateCompany(page, {
    address: {
      zipCode: '80010000',
      street: 'Rua XV de Novembro',
      number: '100',
      district: 'Centro',
      city: 'Curitiba',
      state: 'PR',
    },
    ...(serviceCode === null ? {} : { nationalServiceCode: serviceCode }),
  })
  const [company] = await query<{ id: string }>(`select id from companies where cnpj = $1`, [cnpj])
  return { cnpj, email: `e2e-${cnpj}@teste.local`, companyId: company!.id }
}

export async function updateCompany(page: Page, data: object): Promise<void> {
  const saved = await page.request.put('/api/empresa', { data })
  expect(saved.ok(), await saved.text()).toBe(true)
}

export type Item = { productId: string; priceCents: number }

export async function newCommodity(
  page: Page,
  {
    description = COMMODITY,
    priceCents = 4000,
    ncm = '33059000',
    cfop = '5102',
  }: { description?: string; priceCents?: number; ncm?: string | null; cfop?: string } = {},
): Promise<Item> {
  const created = await page.request.post('/api/produtos', {
    data: {
      description,
      unitOfMeasure: 'un',
      salePriceCents: priceCents,
      costPriceCents: 1000,
      stock: 10,
      ...(ncm === null ? {} : { ncm }),
      cfop,
      taxSituationCode: '102',
    },
  })
  expect(created.ok(), await created.text()).toBe(true)
  const { id } = (await created.json()) as { id: string }
  return { productId: id, priceCents }
}

/** Servico e o produto com NBS. */
export async function newService(
  page: Page,
  { description = SERVICE, priceCents = 6000 } = {},
): Promise<Item> {
  const created = await page.request.post('/api/produtos', {
    data: {
      description,
      unitOfMeasure: 'un',
      salePriceCents: priceCents,
      costPriceCents: 0,
      stock: 100,
      nbsCode: '126021000',
    },
  })
  expect(created.ok(), await created.text()).toBe(true)
  const { id } = (await created.json()) as { id: string }
  return { productId: id, priceCents }
}

export async function newSale(page: Page, items: Item[]): Promise<string> {
  const total = items.reduce((sum, item) => sum + item.priceCents, 0)
  const sold = await page.request.post('/api/vendas', {
    headers: { 'idempotency-key': randomUUID() },
    data: {
      items: items.map((item) => ({
        productId: item.productId,
        quantity: 1,
        unitPriceCents: item.priceCents,
      })),
      payments: [{ method: 'cash', amountCents: total }],
    },
  })
  expect(sold.ok(), await sold.text()).toBe(true)
  return ((await sold.json()) as { sale: { id: string } }).sale.id
}

/** Pede a nota pela api e espera a fila: preparo, e nao o que se prova. */
export async function issueNfce(page: Page, saleId: string): Promise<void> {
  const asked = await page.request.post(`/api/vendas/${saleId}/nota`, { data: {} })
  expect(asked.status(), await asked.text()).toBe(202)
  await expect.poll(async () => (await nfceOf(saleId))[0]?.status).toBe('authorized')
}

export async function issueNfse(page: Page, saleId: string): Promise<void> {
  const asked = await page.request.post(`/api/vendas/${saleId}/nfse`, { data: {} })
  expect(asked.status(), await asked.text()).toBe(202)
  await expect
    .poll(async () => (await nfseOf(saleId))[0]?.status, { timeout: 60_000 })
    .toBe('authorized')
}

/* -------------------------------------------------------------------------- */
/* Estados que a campanha nao provoca                                         */
/* -------------------------------------------------------------------------- */

/*
 * Excecao a "preparo pela api": o emissor falso nao entra em contingencia, nao
 * envelhece uma nota e nao recusa uma vez so. A linha e gravada pelo mesmo
 * repositorio que a api e o worker usam.
 */
type Sql = Parameters<typeof createInvoiceStore>[0]

async function withDatabase<T>(work: (sql: Sql) => Promise<T>): Promise<T> {
  const sql = openDatabase() as unknown as Sql
  try {
    return await work(sql)
  } finally {
    await sql.end()
  }
}

const accessKey = (): string => Array.from({ length: 44 }, () => randomInt(10)).join('')

export async function seedNfce(
  store: Store,
  saleId: string,
  { status, issuedAt }: { status: 'authorized' | 'contingency'; issuedAt: Date },
): Promise<void> {
  const common = {
    accessKey: accessKey(),
    number: 900,
    series: 1,
    xml: '<NFe/>',
    issuedAt: issuedAt.toISOString(),
  }
  await withDatabase((sql) =>
    createInvoiceStore(sql, 'homologacao').save({
      companyId: store.companyId,
      saleId,
      resultado:
        status === 'contingency'
          ? { status, ...common, reason: 'SEFAZ indisponível; nota emitida em contingência.' }
          : { status, ...common, danfeUrl: 'https://fake.fiscal.local/danfe/qa' },
    }),
  )
}

/**
 * Tres minutos passaram desde o ultimo envio: acabou o tempo em que ele ainda poderia
 * estar chegando ao emissor. Esperar de verdade custaria isso a cada caso — TRI-038.
 */
export async function letSendingWindowPass(
  store: Store,
  saleId: string,
  kind: Kind,
): Promise<void> {
  const table = kind === 'NFC-e' ? 'invoices' : 'service_invoices'
  await withDatabase((sql) =>
    withTenant(
      sql,
      store.companyId,
      (tx) => tx`
        UPDATE ${tx(table)}
        SET last_sent_at = last_sent_at - interval '3 minutes',
            updated_at = updated_at - interval '3 minutes'
        WHERE sale_id = ${saleId}
      `,
    ),
  )
}

/** A NFS-e que o emissor recusou, como o worker a grava. */
export async function seedRejectedNfse(
  store: Store,
  saleId: string,
  amountCents: number,
): Promise<void> {
  await withDatabase(async (sql) => {
    const repository = createServiceInvoiceRepository(sql, 'homologacao')
    await repository.open(store.companyId, saleId, {
      amountCents,
      discountCents: 0,
      description: `1x ${SERVICE}`,
      requestedAt: new Date(Date.now() - 60_000),
    })
    await repository.record(
      store.companyId,
      saleId,
      { status: 'rejected', rejection: { code: 'E0160', message: 'Alíquota de ISS inválida.' } },
      new Date(),
    )
  })
}

/* -------------------------------------------------------------------------- */
/* A venda na tela                                                            */
/* -------------------------------------------------------------------------- */

export async function openSale(page: Page, saleId: string): Promise<void> {
  await page.goto(`/app/vendas/${saleId}`)
  await aceitarCookies(page)
  await expect(page.getByRole('heading', { name: 'Documentos fiscais' })).toBeVisible()
  /* Os dois blocos consultam o servidor antes de mostrar o que ha. */
  await expect(page.getByText(/Consultando a NF/u)).toHaveCount(0)
}

export const emitNfce = (page: Page) => page.getByRole('button', { name: 'Emitir NFC-e' })
export const emitNfse = (page: Page) => page.getByRole('button', { name: 'Emitir NFS-e' })
export const invoiceNumbers = (page: Page) => page.getByText(/^Número \d+$/u)
export const pendingNfce = (page: Page) => page.getByText('NFC-e em processamento')
export const noNfce = (page: Page) => page.getByText('Nenhuma NFC-e emitida para esta venda.')
export const confirmDialog = (page: Page) => page.getByRole('alertdialog')

const REASONS = {
  'NFC-e': 'Venda registrada com o valor errado',
  'NFS-e': 'Serviço lançado em duplicidade',
}

export type Kind = keyof typeof REASONS

const openerName = (kind: Kind) => (kind === 'NFC-e' ? 'Cancelar nota' : 'Cancelar NFS-e')

export const confirmCancelButton = (page: Page, kind: Kind) =>
  confirmDialog(page).getByRole('button', {
    name: new RegExp(`^(${openerName(kind)}|Processando)`, 'u'),
  })

export const reasonField = (page: Page, kind: Kind) => page.getByPlaceholder(REASONS[kind])

/** Abre o dialogo de cancelamento e preenche a justificativa. */
export async function startCancel(
  page: Page,
  kind: Kind,
  reason = 'Venda de teste da campanha',
): Promise<void> {
  await page.getByRole('button', { name: openerName(kind), exact: true }).click()
  await reasonField(page, kind).fill(reason)
}

export async function reverseSale(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Estornar venda' }).click()
  await page.getByLabel('Motivo do estorno').fill('Cliente desistiu')
  await confirmDialog(page).getByRole('button', { name: 'Estornar', exact: true }).click()
}

/* -------------------------------------------------------------------------- */
/* O que ficou gravado                                                        */
/* -------------------------------------------------------------------------- */

export const nfceOf = (saleId: string) =>
  query<{ status: string; number: number | null; code: string | null }>(
    `select status, number::int as number, rejection_code as code
       from invoices where sale_id = $1 order by created_at`,
    [saleId],
  )

export const nfceXmlOf = async (saleId: string): Promise<string> => {
  const [row] = await query<{ xml: string }>(`select xml from invoices where sale_id = $1`, [
    saleId,
  ])
  return row?.xml ?? ''
}

export const nfseOf = (saleId: string) =>
  query<{ status: string; amount: number; description: string }>(
    `select status, amount_cents::int as amount, description
       from service_invoices where sale_id = $1 order by created_at`,
    [saleId],
  )

export const saleStatusOf = async (saleId: string): Promise<string> => {
  const [row] = await query<{ status: string }>(`select status from sales where id = $1`, [saleId])
  return row!.status
}

export const salesCountOf = async (companyId: string): Promise<number> => {
  const [row] = await query<{ total: number }>(
    `select count(*)::int as total from sales where company_id = $1`,
    [companyId],
  )
  return row!.total
}

/** O que a trilha guardou dos cancelamentos de nota desta venda. */
export const cancellationsOf = (saleId: string) =>
  query<{ kind: string }>(
    `select case when after ? 'serviceInvoice' then 'NFS-e' else 'NFC-e' end as kind
       from audit_logs
      where entity_id = $1
        and coalesce(after->>'invoice', after->>'serviceInvoice') = 'cancelled'
      order by 1`,
    [saleId],
  )
