import { expect, test } from '@playwright/test'
import { aceitarCookies, lojaNova } from './apoio'

/**
 * Fluxo 14 — a foto do produto e o anexo do chamado, pela TELA (NR-285, RF-017,
 * US-062).
 *
 * As duas telas ja tiveram um campo que fingia: a foto escolhida sumia ao
 * salvar, e do anexo so ia o nome. O que se prova aqui e que o arquivo volta.
 */

/** Uma imagem de verdade, feita no navegador: grande, para provar a reducao. */
async function fotoGrande(page: import('@playwright/test').Page): Promise<Buffer> {
  const base64 = await page.evaluate(() => {
    const tela = document.createElement('canvas')
    tela.width = 2400
    tela.height = 1200
    const pincel = tela.getContext('2d')!
    pincel.fillStyle = '#c0392b'
    pincel.fillRect(0, 0, 2400, 1200)
    return tela.toDataURL('image/png').split(',')[1]!
  })
  return Buffer.from(base64, 'base64')
}

const largura = (img: import('@playwright/test').Locator) =>
  img.evaluate((i: HTMLImageElement) => i.naturalWidth)

test('a foto entra no cadastro, aparece onde se procura o produto, e sai', async ({ page }) => {
  await lojaNova(page.request)
  await page.goto('/app/produtos/novo')
  await aceitarCookies(page)

  await page.getByLabel('Descrição').fill('Caneca vermelha')
  const categoria = page.getByLabel('Categoria (obrigatório)')
  await categoria.fill('Louças')
  await page.keyboard.press('Enter')
  await page.getByLabel('Preço de venda').fill('30,00')

  /* Arquivo que nao e imagem: a tela diz, e nada muda. */
  const seletor = page.getByLabel('Foto do produto')
  await seletor.setInputFiles({
    name: 'planilha.jpg',
    mimeType: 'image/jpeg',
    buffer: Buffer.from('nao sou uma foto'),
  })
  await expect(page.getByText('Não deu para abrir esta imagem.')).toBeVisible()

  await seletor.setInputFiles({
    name: 'caneca.png',
    mimeType: 'image/png',
    buffer: await fotoGrande(page),
  })
  await expect(page.getByAltText('Foto escolhida')).toBeVisible()
  await expect(page.getByText('Não deu para abrir esta imagem.')).toHaveCount(0)
  await page.getByRole('button', { name: 'Cadastrar produto' }).click()

  /* No catalogo, ja reduzida: 800 pixels, e nao os 2400 que entraram. */
  const cartao = page.getByRole('link', { name: /Caneca vermelha/ })
  await expect(cartao.locator('img')).toBeVisible()
  await expect.poll(() => largura(cartao.locator('img'))).toBe(800)

  /* No PDV. */
  await page.goto('/app/vendas/nova')
  await page.getByRole('button', { name: /Seguir sem identificar/ }).click()
  const noPdv = page.getByRole('button', { name: /Caneca vermelha/ })
  await expect.poll(() => largura(noPdv.locator('img'))).toBe(800)

  /* Na edicao ela vem preenchida, e tirar volta ao icone. */
  await page.goto('/app/produtos')
  await cartao.click()
  await page.getByRole('link', { name: 'Editar' }).click()
  await page.getByRole('button', { name: 'Tirar foto' }).click()
  await page.getByRole('button', { name: 'Salvar alterações' }).click()
  await expect(page.getByRole('heading', { name: 'Caneca vermelha' })).toBeVisible()
  await page.goto('/app/produtos')
  await expect(cartao).toBeVisible()
  await expect(cartao.locator('img')).toHaveCount(0)
})

test('o print vai com o chamado, e so quem e da loja abre', async ({ page, browser }) => {
  await lojaNova(page.request)
  await page.goto('/app/suporte')
  await aceitarCookies(page)

  await page.getByRole('button', { name: 'Abrir chamado' }).first().click()
  const novo = page.getByRole('dialog')
  await novo.getByLabel('Assunto').fill('A nota não sai')
  await novo.getByLabel('O que aconteceu').fill('Aparece um erro ao emitir. Segue o print.')
  const print = await fotoGrande(page)
  await novo
    .getByLabel('Anexo do chamado')
    .setInputFiles({ name: 'erro na tela.png', mimeType: 'image/png', buffer: print })
  await expect(novo.getByText('erro na tela.png')).toBeVisible()
  await novo.getByRole('button', { name: 'Abrir chamado' }).click()

  await page.getByRole('button', { name: /A nota não sai/ }).click()
  const conversa = page.getByRole('dialog')
  const imagem = conversa.getByAltText('Anexo: erro na tela.png')
  await expect.poll(() => largura(imagem)).toBe(2400)

  /* Na resposta, um PDF: ele baixa, em vez de aparecer. */
  await conversa.getByLabel('Resposta').fill('Segue também o relatório.')
  await conversa.getByLabel('Anexo do chamado').setInputFiles({
    name: 'relatorio.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.7\nrelatorio'),
  })
  await conversa.getByRole('button', { name: 'Responder' }).click()
  const pdf = conversa.getByRole('link', { name: 'relatorio.pdf' })
  await expect(pdf).toBeVisible()
  const espera = page.waitForEvent('download')
  await pdf.click()
  expect((await espera).suggestedFilename()).toBe('relatorio.pdf')

  /* O mesmo endereco, com a sessao de outra loja: nao existe. */
  const endereco = (await imagem.getAttribute('src'))!
  expect((await page.request.get(endereco)).status()).toBe(200)
  const outra = await browser.newContext()
  await lojaNova(outra.request)
  expect((await outra.request.get(endereco)).status()).toBe(404)
  await outra.close()
})
