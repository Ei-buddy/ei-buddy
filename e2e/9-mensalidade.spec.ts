import { expect, test } from '@playwright/test'
import { aceitarCookies, lojaNova } from './apoio'

/**
 * Fluxo 9 — a mensalidade da EiBuddy pela TELA (NR-063, NR-075, NR-263).
 *
 * A etapa 4 do fluxo 1 do caminho critico, que a NR-049 deixou esperando o
 * preco: a loja nova entra em teste, o dono escolhe o plano e chega ao Pix.
 *
 * O provedor de cobranca e o falso (sem `ASAAS_API_KEY`, fora de producao), e
 * o resto e o de verdade: BFF, api e Postgres. Pagar fica de fora daqui — quem
 * confirma e o banco, e o teste da api (`cobranca-da-mensalidade.test.ts`) vai
 * do Pix pago ate a loja ativa.
 */
test('fluxo 9: loja nova escolhe o plano e chega ao Pix da mensalidade', async ({ page }) => {
  await lojaNova(page.request)
  await page.goto('/app/assinatura')
  await aceitarCookies(page)

  /* Teste gratis aberto no cadastro, e nenhum plano escolhido ainda. */
  await expect(page.getByText('Em teste', { exact: true })).toBeVisible()
  await expect(page.getByText('Nenhum plano', { exact: true })).toBeVisible()

  /* Os tres planos, com o preco que o servidor cobra. */
  for (const preco of ['R$ 89,00', 'R$ 79,00', 'R$ 69,00']) {
    await expect(page.getByText(preco).first()).toBeVisible()
  }

  /* Cupom que nao existe: o motivo aparece, e nada e cobrado. */
  await page.getByPlaceholder('Ex.: PARCEIRO10').fill('NAOEXISTE')
  await page.getByRole('button', { name: 'Conferir cupom' }).click()
  await expect(page.getByText('Não encontramos este cupom.')).toBeVisible()
  await page.getByPlaceholder('Ex.: PARCEIRO10').fill('')

  /* "Com nota fiscal", o segundo. */
  await page.getByRole('button', { name: 'Escolher este plano' }).nth(1).click()
  await expect(page.getByText('Seu plano', { exact: true })).toBeVisible()
  await expect(page.getByText('Fatura em aberto: R$ 79,00')).toBeVisible()

  await page.getByRole('button', { name: 'Pagar com Pix' }).click()
  await expect(page.getByAltText('QR Code para pagamento via Pix')).toBeVisible()
  await expect(page.getByText(/PIX-DE-TESTE/)).toBeVisible()
  await expect(page.getByText('Aguardando confirmação do pagamento...')).toBeVisible()
})

test('fluxo 9: cancela pela tela, sabe ate quando usa, e pode voltar atras', async ({ page }) => {
  await lojaNova(page.request)
  await page.goto('/app/assinatura')
  await aceitarCookies(page)

  /* Sem plano nao ha o que cancelar, e o botao nem aparece. */
  await expect(page.getByRole('button', { name: 'Escolher este plano' }).first()).toBeVisible()
  await expect(page.getByRole('button', { name: 'Cancelar assinatura' })).toHaveCount(0)

  await page.getByRole('button', { name: 'Escolher este plano' }).first().click()
  await expect(page.getByText('Fatura em aberto: R$ 89,00')).toBeVisible()

  /* O que acontece vem antes de confirmar, e desistir nao muda nada. */
  await page.getByRole('button', { name: 'Cancelar assinatura' }).click()
  const dialogo = page.getByRole('alertdialog')
  await expect(dialogo.getByText(/Nada será cobrado.*até o fim do teste/)).toBeVisible()
  await dialogo.getByRole('button', { name: 'Voltar' }).click()
  await expect(page.getByText('Fatura em aberto: R$ 89,00')).toBeVisible()

  await page.getByRole('button', { name: 'Cancelar assinatura' }).click()
  await dialogo.getByRole('button', { name: 'Cancelar assinatura' }).click()
  await expect(page.getByText('Assinatura cancelada', { exact: true })).toBeVisible()
  await expect(page.getByText(/A loja funciona até \d{2}\/\d{2}\/\d{4}/)).toBeVisible()
  await expect(page.getByText(/Fatura em aberto/)).toHaveCount(0)

  await page.getByRole('button', { name: 'Escolher este plano' }).nth(1).click()
  await expect(page.getByText('Fatura em aberto: R$ 79,00')).toBeVisible()
  await expect(page.getByText('Assinatura cancelada', { exact: true })).toHaveCount(0)
})
