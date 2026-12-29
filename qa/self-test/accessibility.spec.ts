import { expect, test } from '@playwright/test'
import { accessibilityFindings } from '../accessibility'

/** Uma tela com um defeito de cada vez: a conferencia que nao reprova nada nao confere nada. */
const pageWith = (body: string, css = '') => `<!doctype html>
<html lang="pt-BR">
  <head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Tela</title>
  <style>body { margin: 0; background: #fff; color: #111 } ${css}</style></head>
  <body><main><h1>Tela</h1>${body}</main></body>
</html>`

const GOOD = '<label for="nome">Nome</label><input id="nome"><button>Salvar</button>'

test('tela boa nao tem achado, e o foco volta aonde estava', async ({ page }) => {
  await page.setContent(pageWith(GOOD))
  await page.getByLabel('Nome').focus()
  expect(await accessibilityFindings(page, 'cadastro')).toEqual([])
  await expect(page.getByLabel('Nome')).toBeFocused()
})

for (const { defect, body, css, expected } of [
  {
    defect: 'contraste baixo',
    body: `${GOOD}<p style="color: #bbb">Troco</p>`,
    expected: /^cadastro · contraste · p · .*contrast of 1\.\d+/u,
  },
  {
    defect: 'campo sem rotulo',
    body: '<input type="text">',
    expected: /^cadastro · rótulo · input · /u,
  },
  {
    defect: 'botao sem nome',
    body: '<button><svg width="10" height="10"></svg></button>',
    expected: /^cadastro · rótulo · button · /u,
  },
  {
    defect: 'foco que nao aparece',
    body: '<button>Salvar</button>',
    css: 'button:focus { outline: none }',
    expected: /^cadastro · foco · button "Salvar" · não mostra que está com o foco$/u,
  },
  {
    defect: 'contorno transparente',
    body: '<button>Salvar</button>',
    css: 'button:focus { outline: 2px solid transparent }',
    expected: /^cadastro · foco · button "Salvar" · não mostra que está com o foco$/u,
  },
  {
    defect: 'foco em menu escondido fora da tela',
    body: `<nav aria-label="Menu" style="position: fixed; left: -300px; width: 200px">
      <a href="#a">Vendas</a><a href="#b">Caixa</a></nav>`,
    expected: /^cadastro · foco · nav "Menu" · vai para fora da tela \(2 paradas do Tab\)$/u,
  },
  {
    defect: 'foco preso',
    body: '<button onkeydown="event.preventDefault()">Salvar</button>',
    expected: /^cadastro · foco · button "Salvar" · prende o teclado$/u,
  },
  {
    defect: 'ordem do foco trocada',
    body: '<button tabindex="3">Salvar</button>',
    expected: /^cadastro · ordem do foco · button · /u,
  },
  {
    defect: 'rolagem lateral',
    body: '<div style="width: 3000px">Tabela larga</div>',
    expected: /^cadastro · rolagem lateral · div "Tabela larga" · passa \d+px da largura$/u,
  },
]) {
  test(`acusa ${defect}, e so isso`, async ({ page }) => {
    await page.setContent(pageWith(body, css))
    expect(await accessibilityFindings(page, 'cadastro')).toEqual([expect.stringMatching(expected)])
  })
}

test('campo de data, que o Tab percorre por dentro, nao e campo preso', async ({ page }) => {
  await page.setContent(
    pageWith(
      '<label for="dia">Vence até</label><input id="dia" type="date"><button>Salvar</button>',
      'input:focus, button:focus { outline: 2px solid #005 }',
    ),
  )
  expect(await accessibilityFindings(page, 'contas')).toEqual([])
})

test('campo de data que nao solta o foco continua reprovado', async ({ page }) => {
  await page.setContent(
    pageWith(
      '<label for="dia">Vence até</label><input id="dia" type="date" onkeydown="event.preventDefault()">',
      'input:focus { outline: 2px solid #005 }',
    ),
  )
  expect(await accessibilityFindings(page, 'contas')).toEqual([
    'contas · foco · input "date" · prende o teclado',
  ])
})

test('foco com transicao, e dialogo que segura o foco, estao certos', async ({ page }) => {
  await page.setContent(
    pageWith(
      '<div role="dialog" aria-label="Aviso"><button onkeydown="event.preventDefault()">Ok</button></div>',
      'button { outline: none; transition: box-shadow 150ms } button:focus { box-shadow: 0 0 0 3px #005 }',
    ),
  )
  expect(await accessibilityFindings(page, 'aviso')).toEqual([])
})

test('o campo que ja estava com o foco, em tela sem animacao, nao e reprovado', async ({
  page,
}) => {
  /* Com movimento reduzido o site deixa uma transicao minima em tudo. */
  await page.setContent(
    pageWith(
      GOOD,
      'input { transition: border-color 0.01ms } input:focus { outline: none; border-color: #005 }',
    ),
  )
  await page.getByLabel('Nome').focus()
  expect(await accessibilityFindings(page, 'cadastro')).toEqual([])
})
