import 'server-only'
import type { AmbienteFiscal } from '@na-regua/contracts'
import { cookies } from 'next/headers'
import { chamarApi } from './api-server'
import { SESSION_COOKIE } from './session'
import type { VendaDoHistorico } from './vendas-api'

/**
 * Uma venda, lida do SERVIDOR do Next — NR-027, US-021.
 *
 * A pagina de detalhe e um componente de servidor: ela precisa do dado antes de
 * renderizar, para `generateMetadata` poder por o numero da venda no titulo da
 * aba. Por isso nao passa pelo BFF — ela ja ESTA no servidor, e dar uma volta
 * pelo proprio Next para falar com a api seria um salto a toa.
 *
 * `server-only` no import de `api-server` continua valendo: se este arquivo
 * entrar num componente de cliente por engano, o build quebra em vez de mandar
 * o token da sessao para o navegador.
 */

type VendaDaApi = {
  id: string
  number: number
  soldAt: string
  customerId: string | null
  customerName: string | null
  status: VendaDoHistorico['status']
  grossAmountCents: number
  discountCents: number
  netAmountCents: number
  taxAmountCents: number
  cardFeeAmountCents: number
  refundedAmountCents: number
  changeCents?: number
  items: {
    productId: string | null
    description: string
    quantity: number
    returnedQuantity: number
    unitPriceCents: number
    totalCents: number
  }[]
  payments: {
    method: string
    amountCents: number
    installments: number | null
  }[]
  invoiceNumber: number | null
  invoiceAccessKey: string | null
  invoiceEnvironment?: AmbienteFiscal | null
  isInvoiceInContingency?: boolean
}

const reais = (centavos: number) => centavos / 100

type Forma = VendaDoHistorico['pagamentos'][number]['forma']

/* A api fala `cash`; a tela procura `dinheiro` em FORMAS. Sem a traducao o
   detalhe mostrava "cash" cru — mesma tabela de `vendas-api.ts`. */
const FORMA_DO_METODO: Record<string, Forma> = {
  cash: 'dinheiro',
  pix: 'pix',
  debit: 'debito',
  credit: 'credito',
  wallet: 'carteira',
}

/** `null` quando nao existe, e de outra loja, ou nao ha sessao. */
export async function buscarVenda(id: string): Promise<VendaDoHistorico | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value
  if (token === undefined) return null

  const r = await chamarApi<VendaDaApi>(`/sales/${encodeURIComponent(id)}`, { token })

  /*
   * O que a api RECUSOU (4xx) vira `null`, e a pagina diz "nao encontrada".
   *
   * Venda de outra loja ja volta 404 da api — um 403 confirmaria que ela existe
   * em algum lugar, e o numero e sequencial por empresa. Endereco digitado errado
   * cai aqui tambem.
   *
   * Servidor fora do ar (5xx) e outra coisa: "nao encontrada" faria o lojista
   * achar que a venda sumiu. Lanca, e o `error.tsx` do painel oferece tentar de
   * novo — NR-308.
   */
  if (!r.ok) {
    if (r.status >= 500) throw new Error(`A venda não respondeu (HTTP ${r.status}).`)
    return null
  }

  const v = r.dados

  return {
    id: v.id,
    numero: v.number,
    data: v.soldAt,
    clienteId: v.customerId,
    clienteNome: v.customerName,
    status: v.status,
    bruto: reais(v.grossAmountCents),
    desconto: reais(v.discountCents),
    /* Total e o que o cliente pagou; `netAmountCents` e o liquido da loja. */
    total: reais(v.grossAmountCents - v.discountCents),
    liquido: reais(v.netAmountCents),
    imposto: reais(v.taxAmountCents),
    taxaCartao: reais(v.cardFeeAmountCents),
    devolvidoValor: reais(v.refundedAmountCents),
    troco: reais(v.changeCents ?? 0),
    itens: v.items.map((i) => ({
      produtoId: i.productId,
      descricao: i.description,
      quantidade: i.quantity,
      devolvido: i.returnedQuantity,
      precoUnitario: reais(i.unitPriceCents),
      total: reais(i.totalCents),
    })),
    pagamentos: v.payments.map((p) => ({
      forma: FORMA_DO_METODO[p.method] ?? (p.method as Forma),
      valor: reais(p.amountCents),
      parcelas: p.installments,
    })),
    notaNumero: v.invoiceNumber,
    notaChave: v.invoiceAccessKey,
    notaAmbiente: v.invoiceEnvironment ?? null,
    isNotaInContingency: v.isInvoiceInContingency ?? false,
  }
}
