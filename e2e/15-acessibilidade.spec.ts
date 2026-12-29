import { readFileSync } from 'node:fs'
import type { AxeResults } from 'axe-core'
import { expect, test, type Page } from '@playwright/test'
import { clienteNovo, lojaNova, produtoNovo } from './apoio'

/**
 * Fluxo 15 — quem usa leitor de tela, teclado ou enxerga pouco (RNF-055, NR-295).
 *
 * O contraste dos selos do site e o nome do botao de busca no celular passaram
 * meses errados porque ninguem olhava. Aqui a maquina olha: WCAG 2.1 A e AA nas
 * telas de todo dia, nos dois temas e nos dois tamanhos. Tambem reprova tela que
 * transborda para o lado, texto que sai do cartao, cartao colado no outro e erro
 * de script.
 */
const AXE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8')

const PUBLICAS = ['/', '/login', '/criar-conta', '/encerrar-conta', '/politica-de-cookies']
const DO_PAINEL = [
  '/app',
  '/app/vendas/nova',
  '/app/vendas',
  '/app/clientes',
  '/app/produtos',
  '/app/produtos/novo',
  '/app/caixa',
  '/app/compras',
  '/app/orcamentos',
  '/app/agenda',
  '/app/crm',
  '/app/assistente-ia',
  '/app/empresa',
  '/app/assinatura',
  '/app/suporte',
  '/app/conexoes',
  '/app/financeiro/contas-a-pagar',
  '/app/financeiro/conciliacao',
  '/app/financeiro/dre',
  '/app/financeiro/relatorios',
  '/app/financeiro/plano-de-contas',
  '/app/financeiro/taxas-de-recebimento',
]

/**
 * O que a barra de rolagem nao denuncia — NR-313: o texto que passa da borda do
 * cartao dele, e o cartao que encosta no de baixo. Roda DENTRO da pagina, entao
 * nao usa nada daqui de fora.
 */
function desencaixes(): string[] {
  const ehCartao = (e: Element) => {
    const c = getComputedStyle(e)
    return (
      e.getBoundingClientRect().width > 150 &&
      parseFloat(c.borderTopLeftRadius) >= 10 &&
      (parseFloat(c.borderTopWidth) > 0 || c.boxShadow !== 'none')
    )
  }
  const rola = (e: Element | null): boolean =>
    e !== null && (/auto|scroll/u.test(getComputedStyle(e).overflowX) || rola(e.parentElement))
  const cartaoDe = (e: Element | null): Element | null =>
    e === null || ehCartao(e) ? e : cartaoDe(e.parentElement)
  const achados = new Set<string>()

  for (const e of document.querySelectorAll('main *')) {
    const temTexto = [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim())
    const cartao = temTexto && !rola(e) ? cartaoDe(e) : null
    if (cartao === null || getComputedStyle(e).textOverflow === 'ellipsis') continue
    const faixa = document.createRange()
    faixa.selectNodeContents(e)
    const texto = faixa.getBoundingClientRect()
    const sobra = texto.right - cartao.getBoundingClientRect().right
    if (texto.width > 0 && sobra > 0) {
      achados.add(`"${e.textContent?.trim().slice(0, 30)}" sai ${Math.ceil(sobra)}px do cartao`)
    }
  }

  for (const cartao of document.querySelectorAll('main section + section')) {
    const acima = cartao.previousElementSibling
    if (acima === null || !ehCartao(cartao) || !ehCartao(acima)) continue
    const [a, b] = [acima.getBoundingClientRect(), cartao.getBoundingClientRect()]
    const vao = b.top - a.bottom
    if (b.left < a.right && vao > -4 && vao < 8) {
      achados.add(`cartao "${cartao.textContent?.trim().slice(0, 30)}" colado no de cima`)
    }
  }
  return [...achados]
}

/** Os problemas da tela, um por linha: e o que aparece quando o teste falha. */
async function problemasDe(page: Page, rota: string): Promise<string[]> {
  const deScript: string[] = []
  const anotar = (e: Error) => deScript.push(`${rota} · script · ${e.message.slice(0, 160)}`)
  page.on('pageerror', anotar)
  await page.goto(rota)
  await expect(page.locator('h1').first()).toBeVisible()
  /* Esqueleto de carregamento nao e a tela: espera o conteudo. */
  await expect(page.getByRole('status', { name: 'Carregando' })).toHaveCount(0)

  await page.evaluate(AXE)
  const { violations } = await page.evaluate(() =>
    (
      window as unknown as { axe: { run: (d: Document, o: object) => Promise<AxeResults> } }
    ).axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] }),
  )
  const sobra = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  const tortos = await page.evaluate(desencaixes)
  page.off('pageerror', anotar)

  return [
    ...deScript,
    ...(sobra > 1 ? [`${rota} · passa ${sobra}px da largura da tela`] : []),
    ...tortos.map((t) => `${rota} · ${t}`),
    ...violations.flatMap((v) => v.nodes.map((n) => `${rota} · ${v.id} · ${n.target.join(' ')}`)),
  ]
}

for (const { nome, largura, tema } of [
  { nome: 'no computador, tema escuro', largura: 1366, tema: 'dark' },
  { nome: 'no celular, tema claro', largura: 390, tema: 'light' },
]) {
  test(`as telas do dia a dia passam na WCAG AA ${nome}`, async ({ page }) => {
    test.setTimeout(180_000)
    await page.setViewportSize({ width: largura, height: 860 })
    /* Sem animacao: texto no meio de um esmaecer tem contraste de passagem. */
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.addInitScript((t) => {
      localStorage.setItem('nr:tema-painel', t)
      localStorage.setItem('nr:tutorial-visto', '1')
    }, tema)

    const problemas: string[] = []
    for (const rota of PUBLICAS) problemas.push(...(await problemasDe(page, rota)))

    await lojaNova(page.request)
    const cliente = await clienteNovo(page.request, 'Rosa Maria')
    const cents = 1_234_567
    const produto = await produtoNovo(page.request, {
      description: 'Balcao refrigerado',
      salePriceCents: cents,
      stock: 5,
    })
    /* Uma venda de valor alto: loja zerada so tem numero curto, que cabe em
       qualquer lugar. */
    const venda = await page.request.post('/api/vendas', {
      headers: { 'idempotency-key': crypto.randomUUID() },
      data: {
        items: [{ productId: produto.id, quantity: 3, unitPriceCents: cents }],
        payments: [{ method: 'pix', amountCents: 3 * cents }],
        customerId: cliente.id,
      },
    })
    expect(venda.status(), await venda.text()).toBe(201)
    for (const rota of DO_PAINEL) problemas.push(...(await problemasDe(page, rota)))

    expect(problemas).toEqual([])
  })
}

/* O campo de busca com o atalho so existe no computador: os dois casos acima nunca o
   viam no tema claro — TRI-010. */
test('o topo do painel passa na WCAG AA no computador, tema claro', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 860 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.addInitScript(() => {
    localStorage.setItem('nr:tema-painel', 'light')
    localStorage.setItem('nr:tutorial-visto', '1')
  })
  await lojaNova(page.request)
  expect(await problemasDe(page, '/app')).toEqual([])
})
