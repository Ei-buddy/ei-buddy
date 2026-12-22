import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { aceitarCookies, lojaNova } from './apoio'

/**
 * Fluxo 13 — levar os dados embora, pela TELA (NR-284, RF-125, LGPD art. 18).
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
