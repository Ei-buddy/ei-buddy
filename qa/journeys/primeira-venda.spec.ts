import { aceitarCookies, cnpjNovo, produtoNovo } from '../../e2e/apoio'
import { checkAccessibility } from '../accessibility'
import { cell, expect, test } from '../campaign'
import { query } from '../database'

/**
 * Do cadastro ate a primeira venda. A celula de prova da NR-421; as outras
 * condicoes sao da NR-423.
 */
const PRODUCT = 'Arroz Campanha 5kg'
const PRICE_CENTS = 2890

type StoredSale = {
  status: string
  gross: number
  paid: number
  method: string
  stock: number
}

const salesOf = (cnpj: string): Promise<StoredSale[]> =>
  query<StoredSale>(
    `select s.status, s.gross_amount_cents::int as gross, p.amount_cents::int as paid, p.method,
            (select stock from products where company_id = c.id and description = $2) as stock
       from companies c
       join sales s on s.company_id = c.id
       join payments p on p.sale_id = s.id
      where c.cnpj = $1`,
    [cnpj, PRODUCT],
  )

test(
  'cadastra a loja e fecha a primeira venda',
  cell({
    journey: 'primeira-venda',
    condition: 'caminho-feliz',
    known: [
      { triage: 'TRI-012', error: 'aside "EiBuddyTela principal', screens: ['celular'] },
      { triage: 'TRI-012', error: 'aside "CarrinhoNada no carrinho', screens: ['celular'] },
    ],
  }),
  async ({ page, isMobile }) => {
    const cnpj = cnpjNovo()

    await page.goto('/criar-conta')
    await aceitarCookies(page)
    await page.getByLabel('Nome completo').fill('Dona Campanha')
    await page.getByLabel('E-mail').fill(`qa-${cnpj}@teste.local`)
    await page.getByLabel('Razão social da empresa').fill('Mercearia Campanha LTDA')
    await page.getByLabel('CNPJ').fill(cnpj)
    await page.getByLabel('Telefone / WhatsApp').fill(`419${cnpj.slice(0, 8)}`)
    await page.getByLabel('Senha', { exact: true }).fill('Senha-e2e-forte-123')
    await page.getByLabel('Confirmar senha').fill('Senha-e2e-forte-123')
    await checkAccessibility(page, 'cadastro, dados')
    await page.getByRole('button', { name: 'Continuar', exact: true }).click()

    await expect(page.getByRole('button', { name: 'Continuar sem cupom' })).toBeVisible()
    await checkAccessibility(page, 'cadastro, cupom')
    await page.getByRole('button', { name: 'Continuar sem cupom' }).click()

    await page.getByRole('checkbox').check()
    await checkAccessibility(page, 'cadastro, termos')
    await page.getByRole('button', { name: 'Criar conta' }).click()
    await expect(page.getByRole('heading', { name: 'Conta criada' })).toBeVisible()
    await checkAccessibility(page, 'conta criada')

    await produtoNovo(page.request, {
      description: PRODUCT,
      salePriceCents: PRICE_CENTS,
      stock: 5,
    })

    await page.goto('/app/vendas/nova')
    await page.getByRole('button', { name: /Seguir sem identificar/ }).click()
    await expect(page.getByRole('button', { name: new RegExp(PRODUCT) })).toBeVisible()
    await checkAccessibility(page, 'nova venda, produtos')
    await page.getByRole('button', { name: new RegExp(PRODUCT) }).click()
    /* No celular o carrinho e uma gaveta, aberta pela barra de baixo. */
    if (isMobile) await page.getByRole('button', { name: /Ver carrinho/ }).click()
    await checkAccessibility(page, 'nova venda, carrinho')
    await page.getByRole('button', { name: /^Finalizar · R\$ 28,90/ }).click()

    const receive = page.getByRole('button', { name: 'Confirmar recebimento em Dinheiro' })
    await expect(receive).toBeVisible()
    await checkAccessibility(page, 'nova venda, pagamento')
    await receive.click()
    await page.getByRole('button', { name: 'Fechar venda' }).click()
    await expect(page.getByRole('heading', { name: 'Documentos fiscais' })).toBeVisible()
    await checkAccessibility(page, 'venda fechada')

    expect(await salesOf(cnpj)).toEqual([
      { status: 'settled', gross: PRICE_CENTS, paid: PRICE_CENTS, method: 'cash', stock: 4 },
    ])
  },
)
