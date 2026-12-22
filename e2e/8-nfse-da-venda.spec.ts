import { expect, test, type APIRequestContext } from '@playwright/test'
import {
  A1_MODERNO_ATE_2099,
  SENHA_DOS_CERTIFICADOS_DE_TESTE,
} from '../apps/api/src/certificados-de-teste'
import { aceitarCookies, lojaNova } from './apoio'

/**
 * Fluxo 8 — a NFS-e nacional da venda pela TELA (NR-246; DEC-031, NR-241,
 * NR-242).
 *
 * A NFS-e e assincrona: o pedido vira "processando" e a autorizacao chega
 * depois, pela consulta que o WORKER faz. Por isso este fluxo sobe o worker
 * junto (`playwright.config.ts`), com o emissor falso (`FISCAL_PROVIDER=fake`):
 * ele responde "processando" no envio e "autorizada" na primeira consulta. O
 * resto e o de verdade — BFF, api, Postgres, Redis, a fila e a lista de
 * municipios do IBGE.
 *
 * O botao so aparece com certificado A1 valido (NR-241): o A1 aqui e o de
 * teste, autoassinado, que a api abre com a senha antes de guardar. Por isso o
 * E2E da CI roda com uma `SECRETS_KEY` de descarte.
 */

/** Preparacao pela api — o que o teste prova e a tela, nao o cadastro. */
async function preparar(request: APIRequestContext): Promise<{ vendaId: string }> {
  const empresa = await request.put('/api/empresa', {
    data: {
      /* A NFS-e identifica o municipio pelo codigo IBGE, que a api procura
         pela cidade e UF do endereco. */
      address: {
        zipCode: '80010000',
        street: 'Rua XV de Novembro',
        number: '100',
        district: 'Centro',
        city: 'Curitiba',
        state: 'PR',
      },
      /* 06.01.01 — barbearia, cabeleireiros, manicuros e pedicuros. */
      nationalServiceCode: '060101',
    },
  })
  if (!empresa.ok()) throw new Error(`empresa ${empresa.status()}: ${await empresa.text()}`)

  const certificado = await request.put('/api/empresa/credenciais-fiscais', {
    data: {
      certificateBase64: A1_MODERNO_ATE_2099,
      certificatePassword: SENHA_DOS_CERTIFICADOS_DE_TESTE,
    },
  })
  if (!certificado.ok()) {
    throw new Error(`certificado ${certificado.status()}: ${await certificado.text()}`)
  }

  /* Servico e o produto com NBS. */
  const produto = await request.post('/api/produtos', {
    data: {
      description: 'Corte E2E',
      unitOfMeasure: 'un',
      salePriceCents: 6000,
      costPriceCents: 0,
      stock: 100,
      nbsCode: '126021000',
    },
  })
  if (!produto.ok()) throw new Error(`produto ${produto.status()}: ${await produto.text()}`)
  const { id: productId } = (await produto.json()) as { id: string }

  const venda = await request.post('/api/vendas', {
    headers: { 'idempotency-key': crypto.randomUUID() },
    data: {
      items: [{ productId, quantity: 1, unitPriceCents: 6000 }],
      payments: [{ method: 'cash', amountCents: 6000 }],
    },
  })
  if (!venda.ok()) throw new Error(`venda ${venda.status()}: ${await venda.text()}`)
  const { sale } = (await venda.json()) as { sale: { id: string } }
  return { vendaId: sale.id }
}

test('servico vendido: pede a NFS-e na tela, ve processando e depois autorizada', async ({
  page,
}) => {
  /* Ate um minuto esperando o limitador de cadastro (`lojaNova`), mais os ~15 s
     ate o worker consultar: o teto padrao de 90 s nao cabe os dois. */
  test.setTimeout(180_000)
  await lojaNova(page.request)
  const { vendaId } = await preparar(page.request)

  await page.goto(`/app/vendas/${vendaId}`)
  await aceitarCookies(page)
  await expect(page.getByText('Nenhuma NFC-e emitida para esta venda.')).toBeVisible()

  await page.getByRole('button', { name: 'Emitir NFS-e' }).click()
  await expect(page.getByText(/Processando no Ambiente Nacional · R\$\s60,00/)).toBeVisible()

  /* O worker consulta 15 s depois do envio; a tela pergunta a cada 4 s. */
  await expect(page.getByText(/^Número \d+$/)).toBeVisible({ timeout: 60_000 })
  await expect(page.getByRole('button', { name: 'Cancelar NFS-e' })).toBeVisible()
  /* Autorizada em homologacao nao e nota de verdade, e a tela diz — NR-264. */
  await expect(page.getByText('NFS-e de teste')).toBeVisible()
  await expect(page.getByText('Homologação: nota de teste, sem valor fiscal.')).toBeVisible()

  /* Recarregar nao pede de novo: a nota esta guardada, e e ela que aparece. */
  await page.reload()
  await expect(page.getByText(/^Número \d+$/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Emitir NFS-e' })).toHaveCount(0)
})
