import { expect, screenCheck, test } from '../../campaign'

/** As demais telas, encenadas: uma passa, uma falha como o registro diz e uma ninguem abre. */
test('abre o caixa', screenCheck('/app/caixa'), async ({ page }) => {
  await page.setContent('<h1>Caixa</h1>')
  await expect(page.getByRole('heading')).toHaveText('Caixa')
})

test(
  'abre a agenda',
  screenCheck('/app/agenda', [{ triage: 'TRI-001', error: 'agenda quebrada' }]),
  async ({ page }) => {
    await page.setContent('<h1>Agenda</h1>')
    expect(false, 'agenda quebrada').toBe(true)
  },
)
