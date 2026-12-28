import { cell, expect, notApplicable, test } from '../../campaign'

/**
 * Uma celula de cada tipo. Os erros sao encenados: os TRI citados existem, mas nao
 * tem relacao com estas telas.
 */
const JOURNEY = 'pdv'

test('fecha a venda', cell({ journey: JOURNEY, condition: 'caminho-feliz' }), async ({ page }) => {
  await page.setContent('<h1>Venda fechada</h1>')
  await expect(page.getByRole('heading')).toHaveText('Venda fechada')
})

test(
  'erro que ninguem registrou',
  cell({ journey: JOURNEY, condition: 'dado-invalido' }),
  async ({ page }) => {
    await page.setContent('<h1>Algo | deu <b>errado</b></h1>')
    await expect(page.getByRole('heading')).toHaveText('Preço inválido', { timeout: 200 })
  },
)

test(
  'erro registrado, so no celular',
  cell({
    journey: JOURNEY,
    condition: 'internet-lenta',
    known: [{ triage: 'TRI-001', error: 'botão some', screens: ['celular'] }],
  }),
  async ({ page, isMobile }) => {
    await page.setContent('<h1>Enviando</h1>')
    expect(isMobile, 'o botão some').toBe(false)
  },
)

test(
  'erro registrado que ja foi consertado',
  cell({
    journey: JOURNEY,
    condition: 'clique-duplo',
    known: [{ triage: 'TRI-002', error: 'duas vendas' }],
  }),
  async ({ page }) => {
    await page.setContent('<h1>Uma venda</h1>')
    expect(1, 'duas vendas').toBe(1)
  },
)

test(
  'erro novo na mesma celula de um registrado',
  cell({
    journey: JOURNEY,
    condition: 'sessao-vencida',
    known: [{ triage: 'TRI-003', error: 'sem aviso' }],
  }),
  async ({ page }) => {
    await page.setContent('<h1>Entrar</h1>')
    expect.soft(false, 'volta ao login sem aviso').toBe(true)
    expect.soft('vazio', 'o carrinho se perdeu').toBe('cheio')
  },
)

test('falha uma vez so', cell({ journey: 'nota', condition: 'caminho-feliz' }), () => {
  expect(test.info().retry, 'primeira tentativa').toBe(1)
})

test(
  'um registrado aparece e o outro nao',
  cell({
    journey: 'nota',
    condition: 'provedor-fora',
    known: [
      { triage: 'TRI-004', error: 'fila parada' },
      { triage: 'TRI-005', error: 'sem mensagem' },
    ],
  }),
  () => {
    expect('parada', 'fila parada').toBe('andando')
  },
)

notApplicable({
  journey: JOURNEY,
  condition: 'provedor-fora',
  reason: 'a venda em dinheiro não usa provedor',
})

test('teste sem celula', () => undefined)
