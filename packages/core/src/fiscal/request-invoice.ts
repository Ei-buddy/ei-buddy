import { foiDenegada, type InvoiceItem, type IssueInvoiceRequest } from '@na-regua/contracts'
import { AppError } from '../app-error.js'
import { assertCanWrite } from '../authorization.js'
import type { ExecutionContext } from '../context.js'
import type {
  FiscalReadiness,
  InvoiceQueue,
  ItemFiscalDaVenda,
  SaleFiscalReader,
  SaleInvoiceState,
} from '../ports/sale-fiscal.js'
import type { UsageRecorder } from '../ports/usage-events.js'

/**
 * Pedir a nota de uma venda — NR-042, RF-045, RF-046.
 *
 * O gatilho que faltava: o emissor existia, a guarda existia, o consumidor da
 * fila existia, e nada os chamava.
 *
 * ## Enfileira, e nao emite
 *
 * A venda nao pode esperar a SEFAZ (RNF-004). Este caso de uso valida o que da
 * para validar aqui e poe o pedido na fila; quem fala com o provedor e o
 * worker, com espera crescente e fila de descarte.
 *
 * ## A pre-checagem e o coracao — RF-046
 *
 * Produto sem NCM, CFOP ou CST/CSOSN faz a SEFAZ recusar. Recusar aqui custa
 * nada; recusar la gasta transmissao, entra no historico do emitente e volta um
 * codigo numerico que ninguem le.
 *
 * E a mensagem NOMEIA os produtos. "Dados fiscais incompletos" manda o lojista
 * abrir um por um; "Cafe torrado 500g e Refrigerante 2L precisam de NCM" manda
 * ele direto aos dois. O cadastro deixa esses campos opcionais justamente
 * porque este momento existe.
 *
 * ## Pedir de novo — NR-265
 *
 * A nota recusada e pedida de novo depois da correcao, na MESMA venda: a SEFAZ
 * nao registrou documento nenhum, e o provedor aceita a mesma referencia. Sem
 * isso, um CSC errado no primeiro teste deixava a venda sem nota para sempre.
 *
 * A autorizada nao sai outra vez, a cancelada tambem nao (a referencia fica
 * presa a ela no provedor), e a denegada menos ainda: reenviar nao resolve
 * irregularidade cadastral.
 */

export type RequestInvoiceDeps = {
  readonly sales: SaleFiscalReader
  readonly queue: InvoiceQueue
  readonly store: SaleInvoiceState
  /** Ausente quando o servidor nao fala com o provedor (emissor falso). */
  readonly readiness?: FiscalReadiness
  /** Conta o que aconteceu, depois de gravado — FR-030. Sem ela, nada e medido. */
  readonly usage?: UsageRecorder | undefined
}

/** A serie das notas de balcao. Uma so, ate haver motivo para mais. */
const SERIE_PADRAO = 1

/** Quantos nomes cabem na mensagem antes dela virar uma lista ilegivel. */
const NOMES_NA_MENSAGEM = 3

export async function requestInvoice(
  deps: RequestInvoiceDeps,
  ctx: ExecutionContext,
  input: { readonly saleId: string },
): Promise<{ readonly status: 'queued'; readonly saleId: string }> {
  assertCanWrite(ctx)

  const venda = await deps.sales.forInvoice(ctx.companyId, input.saleId)

  /* Venda de outra empresa responde como inexistente, nunca como proibida: 403
     confirmaria que ela existe. */
  if (venda === undefined) throw AppError.notFound('Venda não encontrada.')

  if (venda.items.length === 0) {
    throw AppError.validation('Esta venda não tem itens, e nota sem item não existe.')
  }

  /*
   * Servico (item com NBS) sai na NFS-e, e nao aqui — DEC-031, NR-241. Sem
   * isso, um corte de cabelo sem NCM travaria a NFC-e da pomada vendida junto,
   * com uma mensagem pedindo NCM para um servico.
   */
  const mercadorias = venda.items.filter((i) => i.nbsCode == null)
  if (mercadorias.length === 0) {
    throw AppError.validation(
      'Esta venda só tem serviços. Para serviço, emita a NFS-e; a NFC-e é para mercadoria.',
    )
  }

  const semClassificacao = mercadorias.filter(naoClassificado)

  if (semClassificacao.length > 0) {
    throw AppError.validation(mensagemDeClassificacao(semClassificacao), [
      { path: 'items', message: 'Produto sem NCM, CFOP ou CST/CSOSN.' },
    ])
  }

  const situacao = await deps.store.situationOf(ctx.companyId, venda.saleId)
  if (situacao?.status === 'authorized' || situacao?.status === 'contingency') {
    /* Ja tem nota: a tela pergunta o estado e a encontra. */
    return { status: 'queued', saleId: venda.saleId }
  }
  if (situacao?.status === 'cancelled') {
    throw AppError.conflict(
      'A NFC-e desta venda foi cancelada. Uma venda não emite uma segunda NFC-e. Nada foi alterado.',
    )
  }
  if (situacao?.status === 'rejected' && foiDenegada(situacao.rejection)) {
    throw AppError.conflict(situacao.rejection.message)
  }

  const falta = await deps.readiness?.blockedBecause(ctx.companyId)
  if (falta !== undefined) throw AppError.conflict(falta)

  /*
   * O desconto da venda e no TOTAL — NR-243. A NFS-e leva a parte dos
   * servicos (na proporcao do valor deles, como `montarServico` calcula), e a
   * NFC-e leva o resto: assim as duas notas somam o desconto inteiro.
   */
  const bruto = somaDosItens(venda.items)
  const desconto = venda.discountCents ?? 0
  const parteDosServicos =
    bruto > 0 ? Math.round((desconto * (bruto - somaDosItens(mercadorias))) / bruto) : 0
  const descontoDaMercadoria = desconto - parteDosServicos

  const request: IssueInvoiceRequest = {
    companyId: ctx.companyId,
    saleId: venda.saleId,
    series: SERIE_PADRAO,
    items: comDesconto(mercadorias.map(paraItemDaNota), descontoDaMercadoria),
    /* Os pagamentos fecham no total DESTA nota: so a mercadoria, ja com o
       desconto dela. */
    payments: pagamentosDaParte(
      venda.payments,
      somaDosItens(mercadorias) - descontoDaMercadoria,
    ).map((p) => ({ method: p.method, amountCents: p.amountCents })),
    ...(venda.recipient === undefined ? {} : { recipient: venda.recipient }),
    requestedAt: ctx.now.toISOString(),
    requestedBy: ctx.userId,
  }

  /* A recusa sai ANTES do pedido novo: com ela la, o emissor devolveria a
     resposta antiga e a tela mostraria o erro ja corrigido. */
  const isCorrection = situacao?.status === 'rejected'
  if (isCorrection) await deps.store.discardRejected(ctx.companyId, venda.saleId)

  const hasEnqueued = await deps.queue.enqueue(request)
  if (hasEnqueued) deps.usage?.record(ctx, isCorrection ? 'invoice_corrected' : 'invoice_requested')

  /*
   * "Na fila", e nao "emitida".
   *
   * Dizer "emitida" aqui seria mentir: a SEFAZ ainda nao viu a nota. A tela
   * mostra o estado de verdade e acompanha — RF-054 pede exatamente que o
   * estado fiscal seja explicito.
   */
  return { status: 'queued', saleId: venda.saleId }
}

const naoClassificado = (i: ItemFiscalDaVenda): boolean =>
  i.ncm === null || i.cfop === null || i.taxSituationCode === null

/**
 * A mensagem que manda o lojista ao lugar certo.
 *
 * Corta em tres nomes: uma venda de trinta itens sem classificacao viraria um
 * paragrafo que ninguem le, e o primeiro produto ja basta para ele entender o
 * que fazer.
 */
function mensagemDeClassificacao(itens: readonly ItemFiscalDaVenda[]): string {
  const nomes = itens.slice(0, NOMES_NA_MENSAGEM).map((i) => i.description)
  const resto = itens.length - nomes.length

  const lista = resto > 0 ? `${nomes.join(', ')} e mais ${resto}` : nomes.join(', ')

  return (
    `Falta classificação fiscal em: ${lista}. ` +
    'Informe NCM, CFOP e CST/CSOSN no cadastro do produto para emitir a nota.'
  )
}

/**
 * O item da venda vira item da nota.
 *
 * `!` nos tres campos fiscais porque `naoClassificado` ja recusou os nulos —
 * chegar aqui com um deles vazio seria defeito de programacao, e nao entrada
 * invalida.
 */
const paraItemDaNota = (i: ItemFiscalDaVenda): InvoiceItem => ({
  /* Item sem produto (venda avulsa) usa o proprio id da linha como codigo: a
     nota exige um, e inventar "SEM-CODIGO" repetiria o mesmo valor em itens
     diferentes. */
  productId: i.productId ?? i.description,
  description: i.description,
  quantity: i.quantity,
  unitPriceCents: i.unitPriceCents,
  unitOfMeasure: i.unitOfMeasure,
  ncm: i.ncm!,
  cfop: i.cfop!,
  taxSituationCode: i.taxSituationCode!,
})

const somaDosItens = (itens: readonly ItemFiscalDaVenda[]): number =>
  itens.reduce((s, i) => s + i.unitPriceCents * i.quantity, 0)

/**
 * O desconto da nota rateado entre os itens, na proporcao do valor de cada um
 * — NR-243. Cada item fica com a sua parte arredondada para baixo, e o
 * centavo que sobra vai para o item de maior valor: a soma fecha exata e
 * nenhum item recebe desconto maior que ele.
 */
export function comDesconto(itens: InvoiceItem[], desconto: number): InvoiceItem[] {
  const total = itens.reduce((s, i) => s + i.unitPriceCents * i.quantity, 0)
  if (desconto <= 0 || total <= 0) return itens

  const partes = itens.map((i) => Math.floor((desconto * i.unitPriceCents * i.quantity) / total))
  const sobra = desconto - partes.reduce((s, v) => s + v, 0)
  let maior = 0
  itens.forEach((i, n) => {
    const atual = itens[maior]!
    if (i.unitPriceCents * i.quantity > atual.unitPriceCents * atual.quantity) maior = n
  })
  partes[maior] = (partes[maior] ?? 0) + sobra

  return itens.map((i, n) => (partes[n] === 0 ? i : { ...i, discountCents: partes[n]! }))
}

/**
 * Os pagamentos ajustados ao total que a nota leva — NR-241, NR-243.
 *
 * Venda com mercadoria e servico tem duas notas, e a NFC-e so pode dizer que
 * foi paga a parte DELA: com o pagamento inteiro, o valor pago passaria do
 * total da nota. Cada forma fica com a sua proporcao, arredondada para baixo,
 * e o centavo que sobra vai para a ultima — a soma fecha exata no total da
 * nota. Quando os pagamentos ja somam o total, voltam intactos.
 */
export function pagamentosDaParte<P extends { readonly amountCents: number }>(
  pagamentos: readonly P[],
  alvo: number,
): P[] {
  const pago = pagamentos.reduce((s, p) => s + p.amountCents, 0)
  if (pago <= 0 || pago === alvo) return [...pagamentos]

  const proporcionais = pagamentos.map((p) => ({
    ...p,
    amountCents: Math.floor((p.amountCents * alvo) / pago),
  }))
  const sobra = alvo - proporcionais.reduce((s, p) => s + p.amountCents, 0)
  const ultimo = proporcionais.at(-1)
  if (ultimo !== undefined && sobra > 0) {
    proporcionais[proporcionais.length - 1] = { ...ultimo, amountCents: ultimo.amountCents + sobra }
  }
  return proporcionais.filter((p) => p.amountCents > 0)
}
