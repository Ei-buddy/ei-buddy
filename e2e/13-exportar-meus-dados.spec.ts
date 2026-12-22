import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { aceitarCookies, lojaNova } from './apoio'

/**
 * Fluxo 13 — levar os dados embora e encerrar a conta, pela TELA (NR-284, NR-288,
 * RF-125, LGPD art. 18).
 *
 * A tela gerava o pacote no servidor e mandava pedir o arquivo ao Suporte. Aqui
 * o arquivo tem de chegar no computador de quem clicou.
 */
test('exportar baixa o zip com os dados da loja, e a tela diz o que veio', async ({ page }) => {
  await lojaNova(page.request)
  await page.goto('/app/empresa')
  await aceitarCookies(page)

  const espera = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Exportar meus dados' }).click()
  const arquivo = await espera

  expect(arquivo.suggestedFilename()).toMatch(/^eibuddy-dados-\d{4}-\d{2}-\d{2}\.zip$/)
  const conteudo = await readFile(await arquivo.path())
  /* `PK\x03\x04` abre e `PK\x05\x06` fecha: um zip cortado no meio do caminho
     nao tem o fim. Os nomes dos arquivos ficam em claro no indice. */
  expect(conteudo.subarray(0, 4).toString('latin1')).toBe('PK\x03\x04')
  expect(conteudo.includes(Buffer.from('PK\x05\x06', 'latin1'))).toBe(true)
  for (const nome of ['company.jsonl', 'invoices.jsonl', 'LEIA-ME.txt', 'manifest.json']) {
    expect(conteudo.includes(Buffer.from(nome)), nome).toBe(true)
  }

  await expect(page.getByText(/Pacote baixado: \d+ registros/)).toBeVisible()
  const empresa = page.getByRole('row', { name: /Dados da empresa/ })
  await expect(empresa.getByRole('cell').nth(1)).toHaveText('1')
})

test('pedir o encerramento da conta da um protocolo, e nao abre dois pedidos', async ({ page }) => {
  await lojaNova(page.request)
  await page.goto('/app/privacidade-e-termos')
  await aceitarCookies(page)

  await page.getByRole('button', { name: 'Pedir o encerramento' }).click()
  const confirmar = page.getByRole('alertdialog', { name: 'Encerrar a conta da loja?' })
  await confirmar.getByRole('button', { name: 'Pedir o encerramento' }).click()
  await expect(
    page.getByText(/Pedido de encerramento registrado, protocolo \d{4}-\d+/),
  ).toBeVisible()

  /* Voltando depois, o pedido continua la, e nao ha botao para fazer outro. */
  await page.reload()
  await expect(page.getByText(/Pedido de encerramento registrado/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Pedir o encerramento' })).toHaveCount(0)

  await page.goto('/app/suporte')
  await expect(page.getByRole('button', { name: /Encerrar a conta da loja/ })).toHaveCount(1)

  /* A pagina que a Google Play pede abre sem sessao. */
  await page.context().clearCookies()
  await page.goto('/encerrar-conta')
  await expect(page.getByRole('heading', { name: 'Encerrar a conta', level: 1 })).toBeVisible()
})
