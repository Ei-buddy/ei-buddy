import { expect, test } from '@playwright/test'
import { aceitarCookies, lojaNova } from './apoio'

/**
 * Fluxo 12 — a conta que se repete, pela TELA (NR-280, RF-057, RF-058, RF-084).
 *
 * O servidor ja gerava e encerrava a serie, e ja sugeria o plano de conta pelo
 * historico; nenhuma tela oferecia. Aqui o caminho inteiro, contra a api e o
 * Postgres de verdade.
 */
test('conta mensal vira doze, o plano vem sugerido e encerrar tira so as proximas', async ({
  page,
}) => {
  await lojaNova(page.request)
  await page.goto('/app/financeiro/contas-a-pagar')
  await aceitarCookies(page)

  const daqui = (dias: number) =>
    new Date(Date.now() + dias * 86_400_000).toLocaleDateString('en-CA', {
      timeZone: 'America/Sao_Paulo',
    })

  /* Doze contas de luz, uma por mes. */
  await page.getByRole('button', { name: 'Novo lançamento' }).first().click()
  const novo = page.getByRole('dialog', { name: 'Nova conta a pagar' })
  await novo.getByLabel('Fornecedor').fill('Companhia de Luz')
  await novo.getByLabel('Plano de conta').fill('Energia')
  await page.keyboard.press('Enter')
  await novo.getByLabel('Data de vencimento').fill(daqui(5))
  await novo.getByLabel('Valor').fill('250,00')
  await novo.getByLabel('O que é').fill('Conta de luz')
  await novo.getByLabel('Repete').selectOption({ label: 'Todo mês' })

  await novo.getByLabel('Quantas vezes').fill('1')
  await novo.getByRole('button', { name: 'Lançar título' }).click()
  await expect(novo.getByText('De 2 a 120 vezes.')).toBeVisible()
  await novo.getByLabel('Quantas vezes').fill('12')
  await novo.getByRole('button', { name: 'Lançar título' }).click()
  await expect(page.getByText('12 contas a pagar lançadas.')).toBeVisible()
  await expect(page.getByText(/Conta de luz · .+ · 1 de 12/)).toBeVisible()

  /* A segunda conta do mesmo fornecedor ja vem com o plano de sempre. */
  await page.getByRole('button', { name: 'Novo lançamento' }).first().click()
  await novo.getByLabel('Fornecedor').fill('Companhia de Luz')
  await expect(novo.getByText('Como da última vez com este fornecedor.')).toBeVisible()
  await novo.getByLabel('Data de vencimento').fill(daqui(0))
  await novo.getByLabel('Valor').fill('80,00')
  await novo.getByLabel('O que é').fill('Religação')
  await novo.getByRole('button', { name: 'Lançar título' }).click()
  await expect(page.getByText('Conta a pagar lançada.')).toBeVisible()

  /* Encerrar pela quinta: saem todas as que ainda vao vencer, e a avulsa fica. */
  const linha = page.getByRole('listitem').filter({ hasText: '5 de 12' })
  await linha.getByRole('button', { name: 'Cancelar' }).click()
  const cancelar = page.getByRole('dialog', { name: 'Cancelar lançamento' })
  await cancelar.getByLabel(/Todas as próximas/).check()
  await cancelar.getByRole('button', { name: 'Encerrar recorrência' }).click()
  await expect(page.getByText('Recorrência encerrada: 12 contas futuras canceladas.')).toBeVisible()
  await expect(page.getByText(/de 12/)).toHaveCount(0)
  await expect(page.getByText(/Religação/)).toBeVisible()
})
