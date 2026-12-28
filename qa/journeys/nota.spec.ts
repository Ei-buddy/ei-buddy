import {
  connectProviderFaults,
  type ProviderFaultsControl,
} from '@na-regua/provider-faults/control'
import type { Page } from '@playwright/test'
import { checkAccessibility } from '../accessibility'
import { cell, expect, test } from '../campaign'
import { query } from '../database'
import {
  COMMODITY,
  SERVICE,
  SERVICE_CODE,
  cancellationsOf,
  confirmCancelButton,
  confirmDialog,
  emitNfce,
  emitNfse,
  invoiceNumbers,
  issueNfce,
  issueNfse,
  newCommodity,
  newIssuer,
  newSale,
  letSendingWindowPass,
  newService,
  nfceOf,
  nfceXmlOf,
  nfseOf,
  noNfce,
  openSale,
  pendingNfce,
  reasonField,
  reverseSale,
  saleStatusOf,
  salesCountOf,
  seedNfce,
  seedRejectedNfse,
  startCancel,
  updateCompany,
} from './invoice-support'
import {
  HIDDEN_MENU,
  closeSale,
  countPosts,
  expireSession,
  holdPosts,
  logInAnotherTab,
  loseNextResponse,
  pay,
  reachPayment,
} from './sales-support'

/**
 * Emitir nota — NR-426: NFC-e e NFS-e, com recusa, correcao, contingencia e
 * cancelamento. Cada caso cria a propria loja.
 */
const nfcePath = (saleId: string) => `/api/vendas/${saleId}/nota`
const nfsePath = (saleId: string) => `/api/vendas/${saleId}/nfse`

const HAS_INVOICE = 'Esta venda tem nota emitida. Cancele a nota'
const SIGN_IN = 'Entre na sua conta para continuar.'

let providers: ProviderFaultsControl | undefined

test.afterEach(async () => {
  await providers?.close()
  providers = undefined
})

/** A loja com uma venda de mercadoria fechada. */
async function commoditySale(page: Page, commodity: Parameters<typeof newCommodity>[1] = {}) {
  const store = await newIssuer(page)
  const item = await newCommodity(page, commodity)
  const saleId = await newSale(page, [item])
  return { ...store, saleId, item }
}

/** A loja com uma venda de mercadoria e servico. */
async function mixedSale(page: Page) {
  const store = await newIssuer(page)
  const saleId = await newSale(page, [await newCommodity(page), await newService(page)])
  return { ...store, saleId }
}

async function serviceSale(page: Page, description = SERVICE) {
  const store = await newIssuer(page)
  const saleId = await newSale(page, [await newService(page, { description })])
  return { ...store, saleId }
}

const statusesOf = async (saleId: string) => (await nfceOf(saleId)).map((note) => note.status)
const serviceStatusesOf = async (saleId: string) =>
  (await nfseOf(saleId)).map((note) => note.status)

/** Fecha uma venda no balcao e para na etapa dos documentos fiscais. */
async function sellAtCounter(page: Page, isMobile: boolean) {
  const store = await newIssuer(page)
  await newCommodity(page)
  await reachPayment(page, isMobile, COMMODITY, 4000)
  await pay(page, 'Dinheiro')
  await closeSale(page)
  return store
}

const nfceTile = (page: Page) => page.getByRole('button', { name: /^NFC-e/u })

const onlySaleOf = async (companyId: string): Promise<string> => {
  const [row] = await query<{ id: string }>(`select id from sales where company_id = $1`, [
    companyId,
  ])
  return row!.id
}

/* -------------------------------------------------------------------------- */
/* Caminho feliz                                                              */
/* -------------------------------------------------------------------------- */

test(
  'emite a NFC-e no fim da venda, e ela fica na venda com o XML',
  cell({ journey: 'nota', condition: 'caminho-feliz', known: [HIDDEN_MENU] }),
  async ({ page, isMobile }) => {
    const store = await sellAtCounter(page, isMobile)
    await nfceTile(page).click()
    await expect(page.getByText(/^NFC-e \d+ emitida$/u)).toBeVisible()
    await checkAccessibility(page, 'nota emitida no balcão')

    const saleId = await onlySaleOf(store.companyId)
    expect(await nfceOf(saleId)).toMatchObject([{ status: 'authorized' }])

    await openSale(page, saleId)
    await expect(invoiceNumbers(page)).toBeVisible()
    await expect(page.getByText('NFC-e de teste')).toBeVisible()
    await checkAccessibility(page, 'venda com NFC-e')
    const [file] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Baixar XML' }).click(),
    ])
    expect(file.suggestedFilename()).toMatch(/^nfce-\d{44}\.xml$/u)
  },
)

test(
  'venda com mercadoria e serviço: cada nota leva só a sua parte',
  cell({ journey: 'nota', condition: 'caminho-feliz', known: [HIDDEN_MENU] }),
  async ({ page }) => {
    const { saleId } = await mixedSale(page)
    await openSale(page, saleId)

    await emitNfce(page).click()
    await expect(invoiceNumbers(page)).toHaveCount(1)
    await emitNfse(page).click()
    await expect(page.getByText(/Processando no Ambiente Nacional · R\$\s60,00/u)).toBeVisible()
    await expect(invoiceNumbers(page)).toHaveCount(2, { timeout: 60_000 })
    await checkAccessibility(page, 'venda com as duas notas')

    expect(await nfceOf(saleId)).toMatchObject([{ status: 'authorized' }])
    const xml = await nfceXmlOf(saleId)
    expect(xml).toContain(COMMODITY)
    expect(xml).not.toContain(SERVICE)
    expect(await nfseOf(saleId)).toMatchObject([{ status: 'authorized', amount: 6000 }])
  },
)

test(
  'cancela as duas notas no prazo, e só então a venda pode ser estornada',
  cell({
    journey: 'nota',
    condition: 'caminho-feliz',
    known: [HIDDEN_MENU],
  }),
  async ({ page }) => {
    const { saleId } = await mixedSale(page)
    await issueNfce(page, saleId)
    await issueNfse(page, saleId)
    await openSale(page, saleId)

    await reverseSale(page)
    await expect(page.getByText(HAS_INVOICE)).toBeVisible()
    expect(await saleStatusOf(saleId)).not.toBe('cancelled')

    await startCancel(page, 'NFC-e')
    await checkAccessibility(page, 'cancelar a NFC-e')
    await confirmCancelButton(page, 'NFC-e').click()
    await expect(page.getByText('NFC-e cancelada.', { exact: true })).toBeVisible()
    await startCancel(page, 'NFS-e')
    await confirmCancelButton(page, 'NFS-e').click()
    await expect(page.getByText(/^NFS-e \d+ cancelada\.$/u)).toBeVisible()

    await reverseSale(page)
    await expect(page.getByText(/^Venda estornada\./u)).toBeVisible()
    await page.reload()
    await expect(page.getByText(/^NFS-e \d+ cancelada\.$/u)).toBeVisible()
    await expect(page.getByText('NFC-e cancelada.')).toBeVisible()
    await expect(emitNfce(page)).toHaveCount(0)

    expect(await statusesOf(saleId)).toEqual(['cancelled'])
    expect(await serviceStatusesOf(saleId)).toEqual(['cancelled'])
    expect(await cancellationsOf(saleId)).toEqual([{ kind: 'NFC-e' }, { kind: 'NFS-e' }])
    expect(await saleStatusOf(saleId)).toBe('cancelled')
  },
)

/* -------------------------------------------------------------------------- */
/* Dado invalido                                                              */
/* -------------------------------------------------------------------------- */

test(
  'produto sem NCM: a tela diz qual é, nada sai, e sai depois de corrigir',
  cell({ journey: 'nota', condition: 'dado-invalido' }),
  async ({ page }) => {
    const { saleId, item } = await commoditySale(page, { ncm: null })
    await openSale(page, saleId)

    await emitNfce(page).click()
    await expect(page.getByRole('alert').filter({ hasText: COMMODITY })).toContainText(
      'Falta classificação fiscal',
    )
    expect(await nfceOf(saleId)).toEqual([])

    const fixed = await page.request.patch(`/api/produtos/${item.productId}`, {
      data: { ncm: '33059000' },
    })
    expect(fixed.ok(), await fixed.text()).toBe(true)
    await page.getByRole('button', { name: 'Tentar de novo' }).click()
    await expect(invoiceNumbers(page)).toBeVisible()
    expect(await statusesOf(saleId)).toEqual(['authorized'])
  },
)

test(
  'NFC-e recusada: o motivo fica à vista, corrige o produto e emite',
  cell({ journey: 'nota', condition: 'dado-invalido', known: [HIDDEN_MENU] }),
  async ({ page }) => {
    const { saleId, item } = await commoditySale(page, { cfop: '6102' })
    await openSale(page, saleId)

    await emitNfce(page).click()
    await expect(page.getByText(/CFOP inválido/u)).toBeVisible({ timeout: 30_000 })
    await page.reload()
    await expect(page.getByText('NFC-e recusada')).toBeVisible()
    await expect(page.getByText(/CFOP inválido/u)).toBeVisible()
    await checkAccessibility(page, 'NFC-e recusada')
    expect(await nfceOf(saleId)).toMatchObject([{ status: 'rejected', code: '725' }])

    const fixed = await page.request.patch(`/api/produtos/${item.productId}`, {
      data: { cfop: '5102' },
    })
    expect(fixed.ok(), await fixed.text()).toBe(true)
    await page.getByRole('button', { name: 'Tentar de novo' }).click()
    await expect(invoiceNumbers(page)).toBeVisible({ timeout: 30_000 })
    expect(await statusesOf(saleId)).toEqual(['authorized'])
  },
)

test(
  'NFS-e sem o código de tributação: a tela diz onde preencher, e depois emite',
  cell({
    journey: 'nota',
    condition: 'dado-invalido',
    known: [{ triage: 'TRI-044', error: 'não diz onde preencher o código de tributação' }],
  }),
  async ({ page }) => {
    const store = await newIssuer(page, { serviceCode: null })
    const saleId = await newSale(page, [await newService(page)])
    await openSale(page, saleId)

    await emitNfse(page).click()
    const refusal = page.getByRole('alert').filter({ hasText: 'Tributação' })
    await expect(refusal).toBeVisible()
    await expect
      .soft(refusal, 'a tela não diz onde preencher o código de tributação')
      .toContainText('em Empresa', { timeout: 1_000 })
    expect(await nfseOf(saleId)).toEqual([])
    expect(await salesCountOf(store.companyId)).toBe(1)

    await updateCompany(page, { nationalServiceCode: SERVICE_CODE })
    await emitNfse(page).click()
    await expect(invoiceNumbers(page)).toBeVisible({ timeout: 60_000 })
    expect(await serviceStatusesOf(saleId)).toEqual(['authorized'])
  },
)

test(
  'NFS-e recusada pelo emissor: mostra o motivo e deixa pedir de novo',
  cell({ journey: 'nota', condition: 'dado-invalido', known: [HIDDEN_MENU] }),
  async ({ page }) => {
    /* O emissor falso recusa o servico que tem esta palavra no nome. */
    const { saleId } = await serviceSale(page, 'Corte REJEITAR')
    await openSale(page, saleId)

    await emitNfse(page).click()
    await expect(page.getByText('NFS-e recusada')).toBeVisible({ timeout: 30_000 })
    await expect(page.getByText('Rejeicao simulada pelo emissor falso.')).toBeVisible()
    await checkAccessibility(page, 'NFS-e recusada')

    const posts = countPosts(page, nfsePath(saleId))
    await page.getByRole('button', { name: 'Tentar de novo' }).click()
    await expect(page.getByText('NFS-e recusada')).toBeVisible({ timeout: 30_000 })
    expect(posts()).toBe(1)
    await expect.poll(() => serviceStatusesOf(saleId)).toEqual(['rejected'])
  },
)

test(
  'NFS-e recusada que já pode passar: pedir de novo emite',
  cell({ journey: 'nota', condition: 'dado-invalido' }),
  async ({ page }) => {
    const store = await serviceSale(page)
    await seedRejectedNfse(store, store.saleId, 6000)
    await openSale(page, store.saleId)
    await expect(page.getByText('Alíquota de ISS inválida.')).toBeVisible()

    await page.getByRole('button', { name: 'Tentar de novo' }).click()
    await expect(invoiceNumbers(page)).toBeVisible({ timeout: 60_000 })
    expect(await serviceStatusesOf(store.saleId)).toEqual(['authorized'])
  },
)

test(
  'cancelamento com justificativa curta ou fora do prazo é recusado, e a nota continua',
  cell({ journey: 'nota', condition: 'dado-invalido', known: [HIDDEN_MENU] }),
  async ({ page }) => {
    const store = await commoditySale(page)
    await seedNfce(store, store.saleId, {
      status: 'authorized',
      issuedAt: new Date(Date.now() - 31 * 60_000),
    })
    await openSale(page, store.saleId)

    await startCancel(page, 'NFC-e', 'errado')
    await confirmCancelButton(page, 'NFC-e').click()
    await expect(page.getByText('precisa de ao menos 15 caracteres')).toBeVisible()
    await expect(reasonField(page, 'NFC-e')).toHaveValue('errado')

    await reasonField(page, 'NFC-e').fill('Venda lançada com o valor errado')
    await confirmCancelButton(page, 'NFC-e').click()
    await expect(page.getByText('Passou o prazo de 30 minutos')).toBeVisible()
    await checkAccessibility(page, 'cancelamento recusado')

    await expect(invoiceNumbers(page)).toBeVisible()
    expect(await statusesOf(store.saleId)).toEqual(['authorized'])
    expect(await cancellationsOf(store.saleId)).toEqual([])
  },
)

/* -------------------------------------------------------------------------- */
/* Provedor fora                                                              */
/* -------------------------------------------------------------------------- */

test(
  'com a SEFAZ fora, a venda fecha, a nota pedida fica à vista e sai quando volta',
  cell({
    journey: 'nota',
    condition: 'provedor-fora',
    known: [HIDDEN_MENU],
  }),
  async ({ page, isMobile }) => {
    const store = await newIssuer(page)
    await newCommodity(page)
    providers = await connectProviderFaults()
    await providers.goDown('fiscal', store.companyId)

    await reachPayment(page, isMobile, COMMODITY, 4000)
    await pay(page, 'Dinheiro')
    await closeSale(page)
    await nfceTile(page).click()
    await expect(page.getByText(/ainda está sendo processada/u)).toBeVisible({ timeout: 40_000 })
    await checkAccessibility(page, 'nota ainda processando')
    expect(await providers.hits('fiscal', store.companyId)).toBeGreaterThan(0)
    const saleId = await onlySaleOf(store.companyId)
    expect(await statusesOf(saleId)).not.toContain('authorized')

    await openSale(page, saleId)
    await expect(pendingNfce(page)).toBeVisible()
    await expect(noNfce(page)).toHaveCount(0)
    await checkAccessibility(page, 'venda com a nota pendente')

    await providers.comeBack('fiscal', store.companyId)
    await expect
      .poll(() => statusesOf(saleId), { timeout: 90_000, intervals: [2_000] })
      .toEqual(['authorized'])
    await page.reload()
    await expect(invoiceNumbers(page)).toBeVisible()
  },
)

test(
  'a SEFAZ fica fora mais tempo que as tentativas: a nota pedida não pode sumir',
  cell({
    journey: 'nota',
    condition: 'provedor-fora',
  }),
  async ({ page }) => {
    const store = await commoditySale(page)
    providers = await connectProviderFaults()
    await providers.goDown('fiscal', store.companyId)
    await openSale(page, store.saleId)
    await emitNfce(page).click()

    test.setTimeout(330_000)
    /* Cinco tentativas, com espera de 5, 10, 20 e 40 segundos entre elas. */
    await expect
      .poll(() => providers!.hits('fiscal', store.companyId), {
        timeout: 120_000,
        intervals: [3_000],
      })
      .toBe(5)
    await providers.comeBack('fiscal', store.companyId)

    await page.reload()
    await expect(pendingNfce(page)).toBeVisible()

    /* Ninguem pede de novo: a retomada passa a cada dois minutos e emite. */
    await letSendingWindowPass(store, store.saleId, 'NFC-e')
    await expect
      .poll(() => statusesOf(store.saleId), { timeout: 150_000, intervals: [2_000] })
      .toEqual(['authorized'])
    await page.reload()
    await expect(invoiceNumbers(page)).toBeVisible()
  },
)

test(
  'com o emissor de serviço fora, a NFS-e fica processando à vista e sai quando volta',
  cell({
    journey: 'nota',
    condition: 'provedor-fora',
    known: [HIDDEN_MENU],
  }),
  async ({ page }) => {
    const store = await serviceSale(page)
    providers = await connectProviderFaults()
    await providers.goDown('fiscal', store.companyId)
    await openSale(page, store.saleId)

    await emitNfse(page).click()
    await expect(page.getByText(/Processando no Ambiente Nacional/u)).toBeVisible()
    await expect.poll(() => providers!.hits('fiscal', store.companyId)).toBeGreaterThan(0)
    await checkAccessibility(page, 'NFS-e processando')
    await page.reload()
    await expect
      .soft(
        page.getByText(/Processando no Ambiente Nacional/u),
        'com o emissor fora, a NFS-e pendente some da venda',
      )
      .toBeVisible({ timeout: 10_000 })
    expect(await serviceStatusesOf(store.saleId)).toEqual(['processing'])

    await providers.comeBack('fiscal', store.companyId)
    await expect
      .poll(() => serviceStatusesOf(store.saleId), { timeout: 100_000, intervals: [2_000] })
      .toEqual(['authorized'])
    await page.reload()
    await expect(invoiceNumbers(page)).toBeVisible()
  },
)

test(
  'cancelar com o provedor fora: as notas continuam valendo e a tela explica',
  cell({
    journey: 'nota',
    condition: 'provedor-fora',
  }),
  async ({ page }) => {
    const store = await mixedSale(page)
    await issueNfce(page, store.saleId)
    await issueNfse(page, store.saleId)
    await openSale(page, store.saleId)
    providers = await connectProviderFaults()
    await providers.goDown('fiscal', store.companyId)

    for (const [kind, path] of [
      ['NFC-e', `${nfcePath(store.saleId)}/cancelamento`],
      ['NFS-e', `${nfsePath(store.saleId)}/cancelamento`],
    ] as const) {
      await startCancel(page, kind)
      const [answer] = await Promise.all([
        page.waitForResponse((response) => new URL(response.url()).pathname === path),
        confirmCancelButton(page, kind).click(),
      ])
      const { error } = (await answer.json()) as { error: { message: string } }
      await expect(page.getByText(error.message)).toBeVisible()
      expect
        .soft(error.message, `o cancelamento da ${kind} com o provedor fora deveria explicar`)
        .toMatch(/emissor|provedor|SEFAZ|não respondeu/u)
      /* O toast cobre o botao seguinte; a lojista o fecharia. */
      await page.reload()
    }
    expect(await providers.hits('fiscal', store.companyId)).toBeGreaterThan(1)
    expect(await statusesOf(store.saleId)).toEqual(['authorized'])
    expect(await serviceStatusesOf(store.saleId)).toEqual(['authorized'])

    await providers.comeBack('fiscal', store.companyId)
    await startCancel(page, 'NFC-e')
    await confirmCancelButton(page, 'NFC-e').click()
    await expect(page.getByText('NFC-e cancelada.', { exact: true })).toBeVisible()
    expect(await statusesOf(store.saleId)).toEqual(['cancelled'])
  },
)

test(
  'o cancelamento sai na SEFAZ e a resposta se perde: tentar de novo resolve',
  cell({ journey: 'nota', condition: 'provedor-fora', known: [HIDDEN_MENU] }),
  async ({ page }) => {
    const store = await commoditySale(page)
    await issueNfce(page, store.saleId)
    await openSale(page, store.saleId)
    providers = await connectProviderFaults()
    await providers.goDown('fiscal', store.companyId, { afterProcessing: true })

    await startCancel(page, 'NFC-e')
    await confirmCancelButton(page, 'NFC-e').click()
    await expect(page.getByText(/O emissor de notas não respondeu agora/u)).toBeVisible()
    expect(await statusesOf(store.saleId)).toEqual(['authorized'])

    await providers.comeBack('fiscal', store.companyId)
    await page.reload()
    await startCancel(page, 'NFC-e')
    await confirmCancelButton(page, 'NFC-e').click()
    await expect(page.getByText('NFC-e cancelada.', { exact: true })).toBeVisible()
    expect(await statusesOf(store.saleId)).toEqual(['cancelled'])

    await reverseSale(page)
    await expect.poll(() => saleStatusOf(store.saleId)).toBe('cancelled')
  },
)

/* TRI-038: o estorno nao via a nota pedida, e ela saia de uma venda estornada. */
test(
  'estorna a venda com a nota ainda na fila: nenhuma nota sai de venda estornada',
  cell({ journey: 'nota', condition: 'provedor-fora', known: [HIDDEN_MENU] }),
  async ({ page }) => {
    const store = await commoditySale(page)
    providers = await connectProviderFaults()
    await providers.goDown('fiscal', store.companyId)
    await openSale(page, store.saleId)
    await emitNfce(page).click()
    await expect(pendingNfce(page)).toBeVisible({ timeout: 40_000 })
    expect(await providers.hits('fiscal', store.companyId)).toBeGreaterThan(0)

    /* Ela foi enviada, e ninguem sabe se saiu: o estorno espera, e diz o que fazer. */
    await reverseSale(page)
    await expect(page.getByText(/não está respondendo.*Nada foi estornado/u)).toBeVisible()
    await expect(page.getByText(/Os envios estão parados por causa do estorno/u)).toBeVisible()
    await checkAccessibility(page, 'estorno esperando a nota')
    expect(await saleStatusOf(store.saleId)).not.toBe('cancelled')

    await providers.comeBack('fiscal', store.companyId)
    await letSendingWindowPass(store, store.saleId, 'NFC-e')
    await page.reload()
    await reverseSale(page)
    await expect(page.getByText(/^Venda estornada\./u)).toBeVisible()
    await expect(noNfce(page)).toBeVisible()
    expect(await saleStatusOf(store.saleId)).toBe('cancelled')

    /* A ultima tentativa da fila sai ate 40 segundos depois da anterior. */
    await page.waitForTimeout(45_000)
    expect(await statusesOf(store.saleId)).toEqual(['rejected'])
  },
)

test(
  'estorna a venda com a NFS-e sem resposta: espera, e nenhuma nota sai depois',
  cell({ journey: 'nota', condition: 'provedor-fora' }),
  async ({ page }) => {
    const store = await serviceSale(page)
    providers = await connectProviderFaults()
    await providers.goDown('fiscal', store.companyId)
    await openSale(page, store.saleId)
    await emitNfse(page).click()
    await expect.poll(() => providers!.hits('fiscal', store.companyId)).toBeGreaterThan(0)

    await reverseSale(page)
    await expect(page.getByText(/NFS-e.*não está respondendo.*Nada foi estornado/u)).toBeVisible()
    expect(await saleStatusOf(store.saleId)).not.toBe('cancelled')

    await providers.comeBack('fiscal', store.companyId)
    await letSendingWindowPass(store, store.saleId, 'NFS-e')
    await page.reload()
    await reverseSale(page)
    await expect(page.getByText(/^Venda estornada\./u)).toBeVisible()

    await page.waitForTimeout(45_000)
    expect(await serviceStatusesOf(store.saleId)).toEqual(['rejected'])
  },
)

test(
  'nota em contingência: a tela diz que está, e não deixa cancelar nem estornar',
  cell({
    journey: 'nota',
    condition: 'provedor-fora',
    known: [
      HIDDEN_MENU,
      { triage: 'TRI-043', error: 'a tela não diz que a nota está em contingência' },
    ],
  }),
  async ({ page }) => {
    const store = await commoditySale(page)
    await seedNfce(store, store.saleId, { status: 'contingency', issuedAt: new Date() })
    await openSale(page, store.saleId)

    await expect(invoiceNumbers(page)).toBeVisible()
    await checkAccessibility(page, 'nota em contingência')
    await expect
      .soft(page.getByText(/contingência/iu), 'a tela não diz que a nota está em contingência')
      .toBeVisible({ timeout: 2_000 })

    await startCancel(page, 'NFC-e')
    await confirmCancelButton(page, 'NFC-e').click()
    await expect(page.getByText('A nota ainda está em contingência')).toBeVisible()
    await reverseSale(page)
    await expect(page.getByText(HAS_INVOICE)).toBeVisible()

    expect(await statusesOf(store.saleId)).toEqual(['contingency'])
    expect(await saleStatusOf(store.saleId)).not.toBe('cancelled')
  },
)

/* -------------------------------------------------------------------------- */
/* Internet lenta                                                             */
/* -------------------------------------------------------------------------- */

test(
  'com a internet lenta, os botões esperam e sai uma nota de cada',
  cell({ journey: 'nota', condition: 'internet-lenta' }),
  async ({ page }) => {
    const { saleId } = await mixedSale(page)
    await openSale(page, saleId)

    const goods = await holdPosts(page, nfcePath(saleId))
    await emitNfce(page).click()
    await expect(page.getByRole('button', { name: 'Emitindo...' })).toBeDisabled()
    goods.release()
    await expect(invoiceNumbers(page)).toHaveCount(1)

    const services = await holdPosts(page, nfsePath(saleId))
    await emitNfse(page).click()
    await expect(page.getByRole('button', { name: 'Pedindo...' })).toBeDisabled()
    services.release()
    await expect(invoiceNumbers(page)).toHaveCount(2, { timeout: 60_000 })

    expect([goods.sent(), services.sent()]).toEqual([1, 1])
    expect(await statusesOf(saleId)).toEqual(['authorized'])
    expect(await serviceStatusesOf(saleId)).toEqual(['authorized'])
  },
)

test(
  'a resposta do pedido se perde, e pedir de novo não emite duas',
  cell({ journey: 'nota', condition: 'internet-lenta' }),
  async ({ page }) => {
    const { saleId } = await mixedSale(page)
    await openSale(page, saleId)

    await loseNextResponse(page, nfcePath(saleId))
    await emitNfce(page).click()
    await expect(page.getByRole('alert').filter({ hasText: 'Sem conexão' })).toBeVisible()
    await page.getByRole('button', { name: 'Tentar de novo' }).click()
    await expect(invoiceNumbers(page)).toHaveCount(1)

    await loseNextResponse(page, nfsePath(saleId))
    await emitNfse(page).click()
    await expect(page.getByRole('alert').filter({ hasText: 'Sem conexão' })).toBeVisible()
    await emitNfse(page).click()
    await expect(invoiceNumbers(page)).toHaveCount(2, { timeout: 60_000 })

    expect(await statusesOf(saleId)).toEqual(['authorized'])
    expect(await serviceStatusesOf(saleId)).toEqual(['authorized'])
  },
)

test(
  'a resposta do cancelamento se perde, e a lojista tenta de novo',
  cell({
    journey: 'nota',
    condition: 'internet-lenta',
    known: [{ triage: 'TRI-042', error: 'a tela continua mostrando a nota cancelada como válida' }],
  }),
  async ({ page }) => {
    const { saleId } = await commoditySale(page)
    await issueNfce(page, saleId)
    await openSale(page, saleId)

    await loseNextResponse(page, `${nfcePath(saleId)}/cancelamento`)
    await startCancel(page, 'NFC-e')
    await confirmCancelButton(page, 'NFC-e').click()
    await expect(page.getByText('Sem conexão. Verifique sua internet.')).toBeVisible()
    await startCancel(page, 'NFC-e')
    await confirmCancelButton(page, 'NFC-e').click()
    await expect(confirmDialog(page)).toHaveCount(0)

    expect(await statusesOf(saleId)).toEqual(['cancelled'])
    expect(await cancellationsOf(saleId)).toHaveLength(1)
    await expect
      .soft(
        page.getByText('NFC-e cancelada.', { exact: true }),
        'a tela continua mostrando a nota cancelada como válida',
      )
      .toBeVisible({ timeout: 5_000 })
  },
)

/* -------------------------------------------------------------------------- */
/* Clique duplo                                                               */
/* -------------------------------------------------------------------------- */

test(
  'clique duplo em emitir e em cancelar faz uma vez só',
  cell({ journey: 'nota', condition: 'clique-duplo' }),
  async ({ page }) => {
    const { saleId } = await mixedSale(page)
    await openSale(page, saleId)

    const goods = countPosts(page, nfcePath(saleId))
    await emitNfce(page).dblclick()
    await expect(invoiceNumbers(page)).toHaveCount(1)
    const services = countPosts(page, nfsePath(saleId))
    await emitNfse(page).dblclick()
    await expect(invoiceNumbers(page)).toHaveCount(2, { timeout: 60_000 })
    expect([goods(), services()]).toEqual([1, 1])

    const cancels = countPosts(page, `${nfcePath(saleId)}/cancelamento`)
    await startCancel(page, 'NFC-e')
    await confirmCancelButton(page, 'NFC-e').dblclick()
    await expect(page.getByText('NFC-e cancelada.', { exact: true })).toBeVisible()
    expect(cancels()).toBe(1)

    expect(await statusesOf(saleId)).toEqual(['cancelled'])
    expect(await serviceStatusesOf(saleId)).toEqual(['authorized'])
    expect(await cancellationsOf(saleId)).toEqual([{ kind: 'NFC-e' }])
  },
)

test(
  'clique duplo na NFC-e do balcão emite uma nota só',
  cell({ journey: 'nota', condition: 'clique-duplo' }),
  async ({ page, isMobile }) => {
    const store = await sellAtCounter(page, isMobile)
    const saleId = await onlySaleOf(store.companyId)
    const posts = countPosts(page, nfcePath(saleId))

    await nfceTile(page).dblclick()
    await expect(page.getByText(/^NFC-e \d+ emitida$/u)).toBeVisible()

    expect(posts()).toBe(1)
    expect(await statusesOf(saleId)).toEqual(['authorized'])
  },
)

/* -------------------------------------------------------------------------- */
/* Sessao vencida                                                             */
/* -------------------------------------------------------------------------- */

test(
  'a sessão vence antes de pedir a nota: entra de novo e emite',
  cell({ journey: 'nota', condition: 'sessao-vencida' }),
  async ({ page }) => {
    const store = await commoditySale(page)
    await openSale(page, store.saleId)
    await expect(emitNfce(page)).toBeVisible()
    await expireSession(page)

    await emitNfce(page).click()
    await expect(page.getByRole('alert').filter({ hasText: SIGN_IN })).toBeVisible()
    expect(await nfceOf(store.saleId)).toEqual([])

    await logInAnotherTab(page, store.email)
    await page.getByRole('button', { name: 'Tentar de novo' }).click()
    await expect(invoiceNumbers(page)).toBeVisible()
    expect(await statusesOf(store.saleId)).toEqual(['authorized'])
  },
)

test(
  'a sessão vence com o cancelamento preenchido: a justificativa não se perde',
  cell({ journey: 'nota', condition: 'sessao-vencida' }),
  async ({ page }) => {
    const store = await commoditySale(page)
    await issueNfce(page, store.saleId)
    await openSale(page, store.saleId)
    const reason = 'Cliente desistiu antes de sair da loja'
    await startCancel(page, 'NFC-e', reason)
    await expireSession(page)

    await confirmCancelButton(page, 'NFC-e').click()
    await expect(page.getByText(SIGN_IN)).toBeVisible()
    expect(await statusesOf(store.saleId)).toEqual(['authorized'])

    await logInAnotherTab(page, store.email)
    await page.getByRole('button', { name: 'Cancelar nota', exact: true }).click()
    await expect(reasonField(page, 'NFC-e')).toHaveValue(reason)
    await confirmCancelButton(page, 'NFC-e').click()
    await expect(page.getByText('NFC-e cancelada.', { exact: true })).toBeVisible()
    expect(await statusesOf(store.saleId)).toEqual(['cancelled'])
  },
)

/* -------------------------------------------------------------------------- */
/* Duas abas                                                                  */
/* -------------------------------------------------------------------------- */

async function sameSaleInAnotherTab(page: Page, saleId: string): Promise<Page> {
  const tab = await page.context().newPage()
  await openSale(tab, saleId)
  return tab
}

test(
  'as duas abas pedem a mesma nota: sai uma só',
  cell({ journey: 'nota', condition: 'duas-abas' }),
  async ({ page }) => {
    const { saleId } = await commoditySale(page)
    await openSale(page, saleId)
    const other = await sameSaleInAnotherTab(page, saleId)

    await emitNfce(page).click()
    await expect(invoiceNumbers(page)).toBeVisible()
    await emitNfce(other).click()
    await expect(invoiceNumbers(other)).toBeVisible()

    expect(await nfceOf(saleId)).toHaveLength(1)
    expect(await invoiceNumbers(other).innerText()).toBe(await invoiceNumbers(page).innerText())
  },
)

test(
  'uma aba cancela a nota, e a outra tenta cancelar de novo',
  cell({
    journey: 'nota',
    condition: 'duas-abas',
    known: [{ triage: 'TRI-042', error: 'a tela continua mostrando a nota cancelada como válida' }],
  }),
  async ({ page }) => {
    const { saleId } = await commoditySale(page)
    await issueNfce(page, saleId)
    await openSale(page, saleId)
    const other = await sameSaleInAnotherTab(page, saleId)

    await startCancel(page, 'NFC-e')
    await confirmCancelButton(page, 'NFC-e').click()
    await expect(page.getByText('NFC-e cancelada.', { exact: true })).toBeVisible()
    await startCancel(other, 'NFC-e')
    await confirmCancelButton(other, 'NFC-e').click()
    await expect(other.getByText('não tem nota fiscal válida para cancelar')).toBeVisible()

    expect(await statusesOf(saleId)).toEqual(['cancelled'])
    expect(await cancellationsOf(saleId)).toHaveLength(1)
    await expect
      .soft(
        other.getByText('NFC-e cancelada.', { exact: true }),
        'a tela continua mostrando a nota cancelada como válida',
      )
      .toBeVisible({ timeout: 5_000 })
  },
)

test(
  'uma aba emite a nota, e a outra, ainda sem saber, tenta estornar a venda',
  cell({ journey: 'nota', condition: 'duas-abas' }),
  async ({ page }) => {
    const { saleId } = await commoditySale(page)
    await openSale(page, saleId)
    const other = await sameSaleInAnotherTab(page, saleId)

    await emitNfce(other).click()
    await expect(invoiceNumbers(other)).toBeVisible()
    await reverseSale(page)
    await expect(page.getByText(HAS_INVOICE)).toBeVisible()

    expect(await saleStatusOf(saleId)).not.toBe('cancelled')
    expect(await statusesOf(saleId)).toEqual(['authorized'])
  },
)
