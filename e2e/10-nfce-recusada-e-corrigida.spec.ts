import { expect, test, type APIRequestContext } from '@playwright/test'
import {
  A1_MODERNO_ATE_2099,
  SENHA_DOS_CERTIFICADOS_DE_TESTE,
} from '../apps/api/src/certificados-de-teste'
import { aceitarCookies, lojaNova } from './apoio'

/**
 * Fluxo 10 — a NFC-e recusada, corrigida e emitida, pela tela (NR-265).
 *
 * Era o caminho sem saida: a SEFAZ recusava, a recusa ficava gravada, a fila
 * ignorava o segundo pedido e a venda nunca mais tinha nota. E fora do PDV nem
 * havia onde pedir. Aqui a venda ja esta fechada, e tudo acontece no detalhe
 * dela — onde o lojista volta depois de corrigir o cadastro.
 *
 * O emissor e o falso COM guarda (`FISCAL_PROVIDER=fake`): recusa CFOP de fora
 * do estado, como a rejeicao 725 da SEFAZ. O resto e o de verdade: BFF, api,
 * Postgres, Redis, a fila e o worker.
 */

/** Preparacao pela api — o que o teste prova e a nota, nao o cadastro. */
async function preparar(request: APIRequestContext) {
  const certificado = await request.put('/api/empresa/credenciais-fiscais', {
    data: {
      certificateBase64: A1_MODERNO_ATE_2099,
      certificatePassword: SENHA_DOS_CERTIFICADOS_DE_TESTE,
    },
  })
  if (!certificado.ok()) {
    throw new Error(`certificado ${certificado.status()}: ${await certificado.text()}`)
  }

  const produto = await request.post('/api/produtos', {
    data: {
      description: 'Pomada E2E',
      unitOfMeasure: 'un',
      salePriceCents: 4000,
      costPriceCents: 1000,
      stock: 10,
      ncm: '33059000',
      /* 6102 e venda para fora do estado: a NFC-e nao aceita. */
      cfop: '6102',
      taxSituationCode: '102',
    },
  })
  if (!produto.ok()) throw new Error(`produto ${produto.status()}: ${await produto.text()}`)
  const { id: productId } = (await produto.json()) as { id: string }

  const venda = await request.post('/api/vendas', {
    headers: { 'idempotency-key': crypto.randomUUID() },
    data: {
      items: [{ productId, quantity: 1, unitPriceCents: 4000 }],
      payments: [{ method: 'cash', amountCents: 4000 }],
    },
  })
  if (!venda.ok()) throw new Error(`venda ${venda.status()}: ${await venda.text()}`)
  const { sale } = (await venda.json()) as { sale: { id: string } }
  return { productId, vendaId: sale.id }
}

test('nota recusada: ve o motivo, corrige o produto, pede de novo e cancela', async ({ page }) => {
  test.setTimeout(180_000)
  await lojaNova(page.request)
  const { productId, vendaId } = await preparar(page.request)

  await page.goto(`/app/vendas/${vendaId}`)
  await aceitarCookies(page)
  await page.getByRole('button', { name: 'Emitir NFC-e' }).click()
  await expect(page.getByText(/CFOP inválido/)).toBeVisible({ timeout: 20_000 })

  /* Sair e voltar mostra a recusa, com o motivo: e onde ele volta amanha. */
  await page.reload()
  await expect(page.getByText('NFC-e recusada')).toBeVisible()

  const corrigido = await page.request.patch(`/api/produtos/${productId}`, {
    data: { cfop: '5102' },
  })
  expect(corrigido.ok(), await corrigido.text()).toBe(true)

  await page.getByRole('button', { name: 'Tentar de novo' }).click()
  await expect(page.getByText('NFC-e de teste')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByText(/^Número \d+$/)).toBeVisible()
  await expect(page.getByText('Homologação: nota de teste, sem valor fiscal.')).toBeVisible()

  /* O XML e o documento fiscal, e sai do nosso banco — RNF-037, NR-267. */
  const [arquivo] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Baixar XML' }).click(),
  ])
  expect(arquivo.suggestedFilename()).toMatch(/^nfce-\d{44}\.xml$/)

  /* Com a nota de pe, o estorno e recusado; cancelada, a venda volta a poder. */
  await page.getByRole('button', { name: 'Cancelar nota' }).click()
  await page.getByPlaceholder('Venda registrada com o valor errado').fill('Venda de teste do E2E')
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancelar nota' }).click()
  await expect(page.getByText('NFC-e cancelada.')).toBeVisible()

  /* E uma venda nao tem segunda NFC-e: depois de recarregar, nem o botao. */
  await page.reload()
  await expect(page.getByText('NFC-e cancelada.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Emitir NFC-e' })).toHaveCount(0)
})
