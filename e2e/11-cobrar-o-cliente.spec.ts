import { expect, test } from '@playwright/test'
import { aceitarCookies, clienteNovo, lojaNova } from './apoio'

/**
 * Fluxo 11 — cobrar pelo WhatsApp da loja (US-033, RF-069, RF-070, NR-271).
 *
 * O caminho inteiro: sem o aceite do cliente a tela barra e leva a ficha; com
 * ele, mostra a mensagem, abre a conversa e a lista passa a dizer quando e por
 * onde cobrou. So o site do WhatsApp e falso.
 */
test('sem aceite nao cobra; com aceite abre a conversa e fica registrado', async ({ page }) => {
  await page.context().route('https://web.whatsapp.com/**', (r) => r.fulfill({ body: 'conversa' }))
  /* "Este computador nao tem o aplicativo", que e o que a tela lembra depois da
     primeira vez. Sem isto ela tenta `whatsapp://`, e o Chromium sem janela fica
     preso no aviso nativo de abrir aplicativo: nenhum clique seguinte chega. */
  await page.addInitScript(() => window.sessionStorage.setItem('nr:whatsapp-caminho', 'web'))
  await lojaNova(page.request)
  const cliente = await clienteNovo(page.request, 'Joana Devedora')
  for (const [description, amountCents] of [
    ['Fiado de dezembro', 5_000],
    ['Conserto do portao', 8_000],
  ] as const) {
    const r = await page.request.post('/api/contas-a-receber', {
      data: { description, amountCents, dueDate: '2027-03-10', customerId: cliente.id },
    })
    expect(r.status(), await r.text()).toBe(201)
  }

  await page.goto('/app/financeiro/contas-a-receber')
  await aceitarCookies(page)
  const linha = page.getByRole('listitem').filter({ hasText: 'Fiado de dezembro' })
  await linha.getByRole('button', { name: 'Cobrar' }).click()

  /* Sem o aceite: barra, diz por que, e leva aonde se resolve. */
  const janela = page.getByRole('dialog', { name: 'Cobrar Joana Devedora' })
  await expect(janela.getByRole('alert')).toContainText('ainda não autorizou mensagens')
  await expect(janela.getByRole('button', { name: 'Abrir WhatsApp' })).toHaveCount(0)
  await janela.getByRole('link', { name: 'Abrir a ficha do cliente' }).click()

  await page.waitForURL(`**/app/clientes/${cliente.id}`)
  const aceite = page.waitForResponse(
    (r) => r.url().includes('/consentimento-whatsapp') && r.request().method() === 'PUT',
  )
  await page.getByRole('button', { name: /autorizou/i }).click()
  expect((await aceite).status()).toBe(200)

  /* Um titulo so, pela lista: a mensagem fala dele e de mais nada. */
  await page.goto('/app/financeiro/contas-a-receber')
  await linha.getByRole('button', { name: 'Cobrar' }).click()
  await expect(janela).toContainText('Quem fala é')
  await expect(janela).toContainText('10/03/2027 (Fiado de dezembro)')
  await expect(janela).not.toContainText('Conserto')

  const conversa = page.context().waitForEvent('page')
  await janela.getByRole('button', { name: 'Abrir WhatsApp' }).click()
  const aba = await conversa
  const url = new URL(aba.url())
  expect(url.hostname).toBe('web.whatsapp.com')
  expect(url.searchParams.get('phone')).toBe('5541988887777')
  expect(url.searchParams.get('text')).toContain('Fiado de dezembro')

  await aba.close()

  await expect(linha).toContainText(/Cobrado hoje às \d{2}:\d{2} pelo WhatsApp da loja/)
  await expect(
    page.getByRole('listitem').filter({ hasText: 'Conserto do portao' }),
  ).not.toContainText('Cobrado')

  /* Pela ficha cobra tudo — e avisa que ja cobrou hoje. */
  await page.goto(`/app/clientes/${cliente.id}`)
  await page.getByRole('button', { name: 'Cobrar no WhatsApp' }).click()
  await expect(janela).toContainText(/Total: R\$\s130,00/)
  await expect(janela).toContainText('Cobrado hoje às')
})
