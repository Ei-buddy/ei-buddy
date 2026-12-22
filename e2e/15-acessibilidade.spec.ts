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
 * transborda para o lado e erro de script.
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
  '/app/financeiro/taxas-de-recebimento',
]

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
  page.off('pageerror', anotar)

  return [
    ...deScript,
    ...(sobra > 1 ? [`${rota} · passa ${sobra}px da largura da tela`] : []),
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
    await clienteNovo(page.request, 'Rosa Maria')
    await produtoNovo(page.request, { description: 'Caneca', salePriceCents: 3000, stock: 5 })
    for (const rota of DO_PAINEL) problemas.push(...(await problemasDe(page, rota)))

    expect(problemas).toEqual([])
  })
}
