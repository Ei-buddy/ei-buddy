/**
 * ============================================================================
 * PONTOS DE INTEGRACAO — VENDAS / PDV
 * ============================================================================
 *
 *  | Funcao              | Endpoint esperado              | Disparo          |
 *  |---------------------|--------------------------------|------------------|
 *  | criarVenda          | POST /vendas                   | fim do carrinho  |
 *  | confirmarDinheiro   | POST /vendas/:id/pagamentos    | recebimento manual|
 *  | listarVendas        | GET  /vendas?de=&ate=          | historico        |
 *  | estornarVenda       | POST /vendas/:id/estorno       | estorno          |
 *
 * O SERVIDOR E QUEM FECHA A VENDA. O carrinho vive no navegador so ate o
 * fechamento; a partir dai, preco, imposto, taxa e estoque sao calculados
 * e gravados no servidor. Confiar no total que o front mandou permitiria
 * alterar preco pelo devtools.
 *
 * ESTORNO precisa ser transacional e cobrir tres coisas de uma vez:
 * devolver o item ao estoque, estornar o titulo em Contas a Receber e
 * cancelar a nota fiscal (ou emitir a de devolucao). Se uma falhar, nenhuma
 * pode valer — venda estornada com estoque nao devolvido vira furo de
 * inventario que ninguem consegue explicar depois.
 */

import type { AmbienteFiscal, SaleConflict } from '@na-regua/contracts'
import { SALE_WITHOUT_ANSWER } from '@na-regua/contracts/sale-conflict-notice'
import { isSaleRefusal } from '@na-regua/contracts/sale-usage'
import { stockWarningNotice, type StockWarning } from '@na-regua/contracts/stock-warning-notice'
import { bffFetch } from './bff-fetch'
import { taxaDaForma, type TabelaDeTaxas } from './taxas-api'
import { baixarArquivo } from './exportar-api'
import { formatDateTime } from './format'
import { pedir } from './http'
import type { FormaPagamento } from './types'

/** Data de referencia do app. */
export const HOJE = '2026-08-24'

/* -------------------------------------------------------------------------- */
/* Carrinho                                                                   */
/* -------------------------------------------------------------------------- */

export type ItemCarrinho = {
  produtoId: string
  codigo: string
  descricao: string
  precoUnitario: number
  precoCusto: number
  quantidade: number
  estoqueDisponivel: number
}

export type TipoDesconto = 'percentual' | 'valor'

export type Desconto = {
  tipo: TipoDesconto
  /** Percentual (0-100) ou valor em reais, conforme o tipo. */
  quantia: number
}

export function subtotalItem(item: ItemCarrinho): number {
  return item.precoUnitario * item.quantidade
}

export function subtotalCarrinho(itens: ItemCarrinho[]): number {
  return itens.reduce((acc, i) => acc + subtotalItem(i), 0)
}

export function valorDesconto(subtotal: number, desconto: Desconto | null): number {
  if (!desconto || desconto.quantia <= 0) return 0

  const bruto =
    desconto.tipo === 'percentual' ? (subtotal * desconto.quantia) / 100 : desconto.quantia

  /* Em CENTAVOS: 10% de R$ 33,33 sao R$ 3,333, e sem arredondar a tela mostrava
     um valor e o servidor gravava outro (achado do QA). Meio centavo arredonda
     para cima, como na calculadora do balcao. */
  const centavos = Math.round(Number((bruto * 100).toFixed(6)))

  /* Nunca deixa o desconto passar do subtotal — total negativo nao existe. */
  return Math.min(centavos / 100, subtotal)
}

export function totalCarrinho(itens: ItemCarrinho[], desconto: Desconto | null): number {
  const sub = subtotalCarrinho(itens)
  return sub - valorDesconto(sub, desconto)
}

export function paraItemCarrinho(produto: {
  id: string
  codigo: string
  descricao: string
  precoVenda: number
  precoCusto: number
  estoque: number
}): ItemCarrinho {
  return {
    produtoId: produto.id,
    codigo: produto.codigo,
    descricao: produto.descricao,
    precoUnitario: produto.precoVenda,
    precoCusto: produto.precoCusto,
    quantidade: 1,
    estoqueDisponivel: produto.estoque,
  }
}

/**
 * Poe itens no carrinho, somando a quantidade do produto que ja esta la.
 *
 * O preco do carrinho vale: num orcamento, e o prometido ao cliente.
 */
export function juntarItens(
  carrinho: readonly ItemCarrinho[],
  novos: readonly ItemCarrinho[],
): ItemCarrinho[] {
  return novos.reduce<ItemCarrinho[]>(
    (atual, novo) =>
      atual.some((i) => i.produtoId === novo.produtoId)
        ? atual.map((i) =>
            i.produtoId === novo.produtoId
              ? { ...i, quantidade: i.quantidade + novo.quantidade }
              : i,
          )
        : [...atual, novo],
    [...carrinho],
  )
}

/** O carrinho so com o que ficou de fora da venda gravada — TRI-017. */
export function itensQueFaltaram(
  itens: readonly ItemCarrinho[],
  faltaram: readonly { productId: string; quantity: number }[],
): ItemCarrinho[] {
  return itens.flatMap((i) => {
    const quantidade = faltaram.find((f) => f.productId === i.produtoId)?.quantity ?? 0
    return quantidade > 0 ? [{ ...i, quantidade }] : []
  })
}

/** O fechamento espera a leitura pendente: sem limite, a rede morta o travaria. */
const ESPERA_DA_LEITURA_MS = 15_000

export type LeituraDeCodigo =
  | { situacao: 'encontrado'; produto: ProdutoDoCatalogo }
  /** A loja nao tem esse cadastro: o conserto e cadastrar. */
  | { situacao: 'fora-do-catalogo' }
  /** Sem rede, sem sessao ou servidor fora: nada se sabe do codigo — TRI-022. */
  | { situacao: 'falhou'; erro: string }

/** Busca pelo EAN lido na camera — RF-018, agora contra a api. */
export async function buscarPorEan(ean: string): Promise<LeituraDeCodigo> {
  const limpo = ean.replace(/\D/g, '')
  if (limpo === '') return { situacao: 'fora-do-catalogo' }

  const r = await pedir<{
    id: string
    description: string
    barcode: string | null
    internalCode: string
    salePriceCents: number
    costPriceCents: number
    stock: number
    photoId: string | null
  }>(`/api/produtos?ean=${encodeURIComponent(limpo)}`, {
    signal: AbortSignal.timeout(ESPERA_DA_LEITURA_MS),
  })

  if (!r.ok) {
    return r.status === 404
      ? { situacao: 'fora-do-catalogo' }
      : { situacao: 'falhou', erro: r.erro }
  }

  const p = r.dados
  return {
    situacao: 'encontrado',
    produto: {
      id: p.id,
      codigo: p.internalCode,
      descricao: p.description,
      ean: p.barcode,
      precoVenda: p.salePriceCents / 100,
      precoCusto: p.costPriceCents / 100,
      estoque: p.stock,
      fotoId: p.photoId,
    },
  }
}

/* -------------------------------------------------------------------------- */
/* Pagamento                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * As formas do balcao. O pagamento e REGISTRADO, e nao cobrado por aqui
 * (ADR-0004: o Asaas nao tem captura presencial): cartao passa na maquininha,
 * Pix cai na chave do lojista, e o operador confirma quando ve o dinheiro.
 */
export const FORMAS: { valor: FormaPagamento; rotulo: string }[] = [
  /* A taxa NAO mora aqui desde a DEC-027: cada loja configura a sua
     (`taxas-api.ts`), e o PDV le a mesma tabela que o servidor usa. */
  { valor: 'dinheiro', rotulo: 'Dinheiro' },
  { valor: 'pix', rotulo: 'Pix' },
  { valor: 'debito', rotulo: 'Débito' },
  { valor: 'credito', rotulo: 'Crédito' },
  { valor: 'carteira', rotulo: 'Carteira' },
]

export type Pagamento = {
  id: string
  forma: FormaPagamento
  valor: number
  status: 'confirmado'
  /** So no credito. Ausente = a vista. */
  parcelas?: number
}

/**
 * Taxa cobrada pela operadora sobre um pagamento, em reais — a previsao que o
 * operador ve antes de fechar. Quem calcula o liquido de verdade e o
 * servidor, com a MESMA tabela (a da loja, ou a padrao).
 */
export function taxaDoPagamento(pagamento: Pagamento, tabela: TabelaDeTaxas): number {
  const taxa = taxaDaForma(tabela, pagamento.forma, pagamento.parcelas ?? 1) ?? 0
  return (pagamento.valor * taxa) / 100
}

/**
 * Valor que efetivamente entra em Contas a Receber: o pago menos a taxa
 * da operadora. E este numero que precisa bater com o extrato — nao o
 * valor de venda.
 */
export function valorLiquido(pagamentos: Pagamento[], tabela: TabelaDeTaxas): number {
  return pagamentos
    .filter((p) => p.status === 'confirmado')
    .reduce((acc, p) => acc + p.valor - taxaDoPagamento(p, tabela), 0)
}

/* -------------------------------------------------------------------------- */
/* Fechamento da venda                                                        */
/* -------------------------------------------------------------------------- */

export type DadosVenda = {
  clienteId: string | null
  clienteNome: string
  itens: ItemCarrinho[]
  desconto: Desconto | null
  pagamentos: Pagamento[]
  /** O orcamento que esta virando venda: o servidor o fecha junto — TRI-023. */
  orcamentoId?: string
}

/**
 * A forma de pagamento da tela para a do contrato.
 *
 * Traducao explicita, e nao um `as`: os dois vocabularios sao independentes —
 * a tela fala portugues com o lojista e a api fala o dominio. Um `as` calaria
 * o compilador no dia em que um dos lados ganhasse uma forma nova, e a venda
 * chegaria com um metodo que a api recusa.
 */
const METODO: Record<FormaPagamento, 'cash' | 'pix' | 'debit' | 'credit' | 'wallet'> = {
  dinheiro: 'cash',
  pix: 'pix',
  debito: 'debit',
  credito: 'credit',
  carteira: 'wallet',
}

/* O caminho de volta: a api devolve `cash` e a tela procura `dinheiro` em
   FORMAS. Sem isto o detalhe da venda mostrava "cash" cru. */
const FORMA_DO_METODO = Object.fromEntries(
  Object.entries(METODO).map(([forma, metodo]) => [metodo, forma]),
) as Record<string, FormaPagamento>

/** Reais para centavos. Arredondar aqui evita 1990.0000000000002 no corpo. */
const emCentavos = (reais: number): number => Math.round(reais * 100)

export type ResultadoDaVenda =
  | {
      ok: true
      id: string
      numero: string
      /**
       * A venda ja existia e foi reconhecida pela chave — RNF-043.
       *
       * A tela precisa saber: "venda registrada" depois de um reenvio faria o
       * operador achar que fechou duas.
       */
      reenvio: boolean
      /** Item vendido sem saldo — AVISO, nao erro (RF-028). Nulo = tudo com saldo. */
      avisoDeEstoque: string | null
    }
  | {
      ok: false
      error: string
      /** O servidor respondeu que nao gravou. Falso = pode haver venda gravada. */
      foiRecusada: boolean
      /** Ninguem sabe se entrou: a mensagem nao pode dizer que nao. */
      semResposta?: true
      /** Ja existe uma venda no lugar desta — TRI-017, TRI-023. */
      conflito?: SaleConflict
    }

/**
 * Fecha a venda contra a api — RF-024 a RF-030.
 *
 * A `chaveDeIdempotencia` vem de fora de proposito (RNF-043): quem a gera e a
 * tela, UMA vez, quando o operador manda fechar. Gerada aqui dentro, cada
 * retentativa teria chave nova e a protecao viraria enfeite — o PDV com
 * internet ruim reenvia, e cada reenvio criaria uma venda, um estoque baixado e
 * um recebivel a mais.
 *
 * O total do front nao vai no corpo: quem calcula imposto, tarifa e liquido e o
 * servidor (RF-040, RF-036). Mandar o total daqui criaria dois lugares para a
 * mesma conta, e eles divergiriam na primeira mudanca de aliquota.
 */
export async function criarVenda(
  dados: DadosVenda,
  chaveDeIdempotencia: string,
): Promise<ResultadoDaVenda> {
  if (dados.itens.length === 0) {
    return { ok: false, error: 'O carrinho está vazio.', foiRecusada: true }
  }

  const subtotal = subtotalCarrinho(dados.itens)

  const corpo = {
    ...(dados.clienteId === null ? {} : { customerId: dados.clienteId }),
    items: dados.itens.map((i) => ({
      productId: i.produtoId,
      quantity: i.quantidade,
      unitPriceCents: emCentavos(i.precoUnitario),
    })),
    payments: dados.pagamentos.map((pg) => ({
      method: METODO[pg.forma],
      amountCents: emCentavos(pg.valor),
      /* 1x vai sem o campo: a vista e a ausencia de parcelamento no contrato. */
      ...(pg.forma === 'credito' && (pg.parcelas ?? 1) > 1 ? { installments: pg.parcelas } : {}),
    })),
    /* O desconto vai em CENTAVOS mesmo quando a tela o pediu em percentual: a
       api guarda o valor concedido, nao a regra que o produziu. */
    ...(dados.desconto === null
      ? {}
      : { discountCents: emCentavos(valorDesconto(subtotal, dados.desconto)) }),
    ...(dados.orcamentoId === undefined ? {} : { quoteId: dados.orcamentoId }),
  }

  let resposta: Response
  try {
    resposta = await bffFetch('/api/vendas', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': chaveDeIdempotencia },
      credentials: 'same-origin',
      body: JSON.stringify(corpo),
    })
  } catch {
    return {
      ok: false,
      foiRecusada: false,
      semResposta: true,
      error: `Sem conexão. ${SALE_WITHOUT_ANSWER}`,
    }
  }

  const json = (await resposta.json().catch(() => ({}))) as {
    sale?: { id: string; number: number }
    stockWarnings?: StockWarning[]
    replayed?: boolean
    error?: { code?: string; message?: string; details?: SaleConflict }
  }

  /* `INTERNAL` e resposta da api: a transacao foi desfeita. Os outros 5xx sao do
     caminho, e a venda pode ter entrado. O sucesso ilegivel, com certeza entrou. */
  const respostaPerdida = resposta.status >= 500 && json.error?.code !== 'INTERNAL'
  if (respostaPerdida || (resposta.ok && json.sale === undefined)) {
    return {
      ok: false,
      foiRecusada: false,
      semResposta: true,
      error: `O servidor não respondeu. ${SALE_WITHOUT_ANSWER}`,
    }
  }

  if (!resposta.ok || json.sale === undefined) {
    const conflito = json.error?.details
    return {
      ok: false,
      foiRecusada: isSaleRefusal(resposta.status),
      error: json.error?.message ?? 'Não foi possível fechar a venda.',
      ...(conflito === undefined ? {} : { conflito }),
    }
  }

  return {
    ok: true,
    id: json.sale.id,
    numero: String(json.sale.number),
    /* 200 e reenvio, 201 e venda nova — a api distingue os dois de proposito. */
    reenvio: resposta.status === 200 || json.replayed === true,
    avisoDeEstoque: stockWarningNotice(json.stockWarnings ?? []),
  }
}

/* -------------------------------------------------------------------------- */
/* Documentos fiscais                                                         */
/* -------------------------------------------------------------------------- */

export type TipoNotaFiscal = 'nfce' | 'nfse'
export type EstadoEmissao = 'ocioso' | 'processando' | 'emitida' | 'erro'

export type NotaEmitida = {
  tipo: TipoNotaFiscal
  numero: string
  chave: string
  /** Link do DANFE/PDF devolvido pelo provedor. */
  url: string
  /** Impostos apurados, guardados para relatorio. */
  impostos: { nome: string; valor: number }[]
}

/**
 * Certificado digital da empresa — RF-004.
 *
 * A emissao depende dele. Esta consulta era `return 'ausente'` fixo: a tela
 * SEMPRE mandava cadastrar certificado, mesmo com um valido no banco, e o botao
 * de emitir nunca aparecia. Agora pergunta ao servidor.
 */
export type SituacaoCertificado = 'ausente' | 'valido' | 'expirado'

export async function situacaoCertificado(): Promise<SituacaoCertificado> {
  return (await prontidaoFiscal()).certificado
}

/** O que a etapa fiscal precisa saber antes de oferecer a emissao. */
export type ProntidaoFiscal = {
  certificado: SituacaoCertificado
  /** Onde o servidor emite — NR-264. `null` quando nao deu para saber. */
  ambiente: AmbienteFiscal | null
}

export async function prontidaoFiscal(): Promise<ProntidaoFiscal> {
  const semResposta: ProntidaoFiscal = { certificado: 'ausente', ambiente: null }
  let resposta: Response
  try {
    resposta = await bffFetch('/api/empresa/credenciais-fiscais', {
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
    })
  } catch {
    /* Sem conexao, tratar como ausente leva o lojista a cadastrar de novo um
       certificado que ja existe. Mas deixar emitir tambem nao serve — a
       emissao falharia adiante. Ausente e o menos ruim, e a tela de Empresa
       mostra a verdade. */
    return semResposta
  }

  if (!resposta.ok) return semResposta

  const c = (await resposta.json().catch(() => ({}))) as {
    environment?: AmbienteFiscal
    hasCertificate?: boolean
    certificateExpiresAt?: string | null
  }

  const ambiente = c.environment ?? null
  if (c.hasCertificate !== true) return { certificado: 'ausente', ambiente }

  /*
   * Comparacao em AAAA-MM-DD, e nao com `Date`: os dois lados sao data pura, e
   * converter para instante traria o fuso de volta ao problema — um certificado
   * que vence hoje viraria expirado as 21h no Brasil.
   */
  const hoje = new Date()
  const dois = (n: number) => String(n).padStart(2, '0')
  const hojeIso = `${hoje.getFullYear()}-${dois(hoje.getMonth() + 1)}-${dois(hoje.getDate())}`

  return {
    certificado: (c.certificateExpiresAt ?? '') < hojeIso ? 'expirado' : 'valido',
    ambiente,
  }
}

/* -------------------------------------------------------------------------- */
/* Historico                                                                  */
/* -------------------------------------------------------------------------- */

export type VendaHistorico = {
  id: string
  numero: string
  data: string
  clienteNome: string
  itens: { descricao: string; quantidade: number; precoUnitario: number }[]
  subtotal: number
  desconto: number
  total: number
  pagamentos: { forma: FormaPagamento; valor: number }[]
  valorLiquido: number
  imposto: number
  nota: { tipo: TipoNotaFiscal; numero: string } | null
  status: 'concluida' | 'estornada'
}

/**
 * O historico de vendas — NR-027, US-021.
 *
 * Era `listarVendas()`, sincrona, devolvendo `lib/mock-data`: o lojista fechava
 * uma venda e o historico continuava sendo o de outra pessoa. Agora vem de
 * `GET /api/vendas/historico`, com filtro, periodo e paginacao no banco.
 *
 * O RESUMO vem junto e fala do filtro inteiro, nao da pagina. Somado no
 * navegador a partir das vinte vendas carregadas, o faturamento sairia varias
 * vezes menor assim que o historico passasse de uma pagina — e um numero que
 * parece certo e o pior tipo de errado.
 */
export type ItemDaVenda = {
  /** Nulo no item avulso: esse nao se devolve por produto. */
  produtoId: string | null
  descricao: string
  quantidade: number
  /** Ja devolvido em devolucoes anteriores — RF-044. */
  devolvido: number
  precoUnitario: number
  total: number
}

export type PagamentoDaVenda = {
  forma: FormaPagamento
  valor: number
  parcelas: number | null
}

export type VendaDoHistorico = {
  id: string
  numero: number
  data: string
  clienteId: string | null
  /** Nulo na venda de balcao sem identificacao — RF-033. */
  clienteNome: string | null
  status: 'open' | 'settled' | 'cancelled' | 'returned'
  bruto: number
  desconto: number
  /** O que o cliente pagou: bruto menos desconto. */
  total: number
  /** O que fica para a loja: sem imposto e sem tarifa de cartao. */
  liquido: number
  imposto: number
  taxaCartao: number
  /** Ja devolvido ao cliente, somando as devolucoes — RF-044. */
  devolvidoValor: number
  /** Troco devolvido em dinheiro — NR-156. */
  troco: number
  itens: ItemDaVenda[]
  pagamentos: PagamentoDaVenda[]
  notaNumero: number | null
  notaChave: string | null
  /** Onde a nota saiu — NR-264. `null` sem nota. */
  notaAmbiente: AmbienteFiscal | null
  /** Saiu, e falta a SEFAZ autorizar — TRI-043. */
  isNotaInContingency: boolean
}

export type ResumoDoHistorico = {
  quantidade: number
  faturamento: number
  /** O que fica depois de desconto, taxa de cartao e imposto das notas. */
  liquido: number
  /** Descontos concedidos — bruto menos isto e a venda liquida do DRE. */
  descontos: number
  tarifas: number
  /** Imposto das notas emitidas (sem nota, zero — NR-185). */
  impostos: number
  /** Nulo quando nao houve venda no filtro — nao zero. */
  ticketMedio: number | null
}

export type PaginaDoHistorico = {
  vendas: VendaDoHistorico[]
  total: number
  pagina: number
  porPagina: number
  resumo: ResumoDoHistorico
}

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
  payments: { method: FormaPagamento; amountCents: number; installments: number | null }[]
  invoiceNumber: number | null
  invoiceAccessKey: string | null
  invoiceEnvironment?: AmbienteFiscal | null
  isInvoiceInContingency?: boolean
}

const reais = (centavos: number) => centavos / 100

const vendaParaTela = (v: VendaDaApi): VendaDoHistorico => ({
  id: v.id,
  numero: v.number,
  data: v.soldAt,
  clienteId: v.customerId,
  clienteNome: v.customerName,
  status: v.status,
  bruto: reais(v.grossAmountCents),
  desconto: reais(v.discountCents),
  /* `netAmountCents` e o LIQUIDO (sem imposto e sem tarifa). Mostra-lo como
     total fazia a venda de R$ 28,90 aparecer como R$ 27,17. */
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
    forma: FORMA_DO_METODO[p.method] ?? (p.method as FormaPagamento),
    valor: reais(p.amountCents),
    parcelas: p.installments,
  })),
  notaNumero: v.invoiceNumber,
  notaChave: v.invoiceAccessKey,
  notaAmbiente: v.invoiceEnvironment ?? null,
  isNotaInContingency: v.isInvoiceInContingency ?? false,
})

export type FiltroDoHistorico = {
  termo: string
  /** AAAA-MM-DD, ou vazio para nao filtrar. */
  de: string
  ate: string
  pagina: number
  porPagina: number
}

export async function carregarHistorico(
  filtro: FiltroDoHistorico,
): Promise<{ ok: true; dados: PaginaDoHistorico } | { ok: false; error: string }> {
  const query = new URLSearchParams({
    page: String(filtro.pagina),
    pageSize: String(filtro.porPagina),
  })

  const termo = filtro.termo.trim()
  if (termo !== '') query.set('q', termo)
  if (filtro.de !== '') query.set('from', filtro.de)
  if (filtro.ate !== '') query.set('to', filtro.ate)

  let resposta: Response
  try {
    resposta = await bffFetch(`/api/vendas/historico?${query.toString()}`, {
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
    })
  } catch {
    return { ok: false, error: 'Sem conexão. Verifique sua internet.' }
  }

  const json = (await resposta.json().catch(() => ({}))) as {
    sales?: VendaDaApi[]
    total?: number
    page?: number
    pageSize?: number
    summary?: {
      salesCount: number
      grossCents: number
      netCents: number
      cardFeeCents: number
      discountCents: number
      taxCents: number
      netAfterFeesCents: number
      averageTicketCents: number | null
    }
    error?: { message?: string }
  }

  if (!resposta.ok || json.sales === undefined || json.summary === undefined) {
    return { ok: false, error: json.error?.message ?? 'Não foi possível carregar o histórico.' }
  }

  return {
    ok: true,
    dados: {
      vendas: json.sales.map(vendaParaTela),
      total: json.total ?? 0,
      pagina: json.page ?? 1,
      porPagina: json.pageSize ?? 20,
      resumo: {
        quantidade: json.summary.salesCount,
        /* Faturamento e o bruto — o que os clientes pagaram. O liquido ja vem
           sem imposto e sem tarifa. */
        faturamento: reais(json.summary.grossCents),
        liquido: reais(json.summary.netAfterFeesCents),
        descontos: reais(json.summary.discountCents ?? 0),
        tarifas: reais(json.summary.cardFeeCents ?? 0),
        impostos: reais(json.summary.taxCents ?? 0),
        ticketMedio:
          json.summary.averageTicketCents === null ? null : reais(json.summary.averageTicketCents),
      },
    },
  }
}

/**
 * Estorna (cancela) a venda inteira — RF-043, NR-122.
 *
 * O servidor devolve os itens ao estoque e reverte o recebivel na mesma
 * transacao, e guarda o motivo. Ele RECUSA, com a mensagem de por que, venda
 * com nota emitida (cancele a nota antes), venda com recebimento ja baixado
 * (estorne a baixa antes) e venda ja cancelada — a mensagem vai direto para a
 * tela.
 *
 * Ate aqui esta funcao recusava sempre, com "ainda nao esta disponivel",
 * enquanto o caso de uso ja existia e o assistente ja o usava.
 */
export async function estornarVenda(
  id: string,
  motivo: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const r = await pedir(`/api/vendas/${encodeURIComponent(id)}/cancelar`, {
    method: 'POST',
    body: JSON.stringify({ reason: motivo.trim() }),
  })
  return r.ok ? { ok: true } : { ok: false, error: r.erro }
}

/**
 * Cancela a NFC-e da venda — RF-050, RF-051.
 *
 * O passo que libera o estorno e a devolucao de uma venda com nota. Dentro de
 * 30 minutos da autorizacao; fora disso o servidor recusa e orienta a nota de
 * devolucao.
 */
export async function cancelarNota(
  vendaId: string,
  justificativa: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const r = await pedir(`/api/vendas/${encodeURIComponent(vendaId)}/nota/cancelamento`, {
    method: 'POST',
    body: JSON.stringify({ reason: justificativa.trim() }),
  })
  return r.ok ? { ok: true } : { ok: false, error: r.erro }
}

/** O que a devolucao fez com o dinheiro, em reais. */
export type ResultadoDaDevolucao = {
  devolvido: number
  /** Sai do caixa: entregar ao cliente. */
  entregarAoCliente: number
  /** Estava em aberto (fiado, parcelas): so deixa de ser recebido. */
  deixaDeReceber: number
  venda: 'open' | 'settled' | 'returned'
}

/**
 * Devolve parte da venda — RF-044. A tela diz produtos e quantidades; o valor
 * quem calcula e o servidor, proporcional ao que o cliente pagou.
 */
export async function devolverItens(
  id: string,
  motivo: string,
  itens: { produtoId: string; quantidade: number }[],
): Promise<{ ok: true; dados: ResultadoDaDevolucao } | { ok: false; error: string }> {
  const r = await pedir<{
    refundCents: number
    paidBackCents: number
    uncollectedCents: number
    status: ResultadoDaDevolucao['venda']
  }>(`/api/vendas/${encodeURIComponent(id)}/devolucao`, {
    method: 'POST',
    body: JSON.stringify({
      reason: motivo.trim(),
      items: itens.map((i) => ({ productId: i.produtoId, quantity: i.quantidade })),
    }),
  })
  if (!r.ok) return { ok: false, error: r.erro }
  return {
    ok: true,
    dados: {
      devolvido: reais(r.dados.refundCents),
      entregarAoCliente: reais(r.dados.paidBackCents),
      deixaDeReceber: reais(r.dados.uncollectedCents),
      venda: r.dados.status,
    },
  }
}

/* -------------------------------------------------------------------------- */
/* Catalogo do balcao — RF-019                                                */
/* -------------------------------------------------------------------------- */

export type ProdutoDoCatalogo = {
  id: string
  codigo: string
  descricao: string
  ean: string | null
  precoVenda: number
  precoCusto: number
  estoque: number
  /** O arquivo da foto — NR-285. */
  fotoId: string | null
}

/**
 * Busca no SERVIDOR, e nao filtro sobre uma lista carregada.
 *
 * O catalogo de uma mercearia tem milhares de itens; traze-lo inteiro para
 * filtrar no navegador custa a primeira abertura da tela e piora com o
 * crescimento da loja — exatamente ao contrario do que deveria.
 *
 * Termo vazio devolve o comeco do catalogo, que e o estado em que o PDV abre.
 * Lista vazia e resposta legitima aqui: "nenhum produto com esse nome".
 */
export async function carregarCatalogo(
  termo: string,
): Promise<{ ok: true; produtos: ProdutoDoCatalogo[] } | { ok: false; error: string }> {
  const busca = termo.trim()

  let resposta: Response
  try {
    resposta = await bffFetch(
      busca === '' ? '/api/produtos' : `/api/produtos?q=${encodeURIComponent(busca)}`,
      {
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
      },
    )
  } catch {
    return { ok: false, error: 'Sem conexão. Verifique sua internet.' }
  }

  const json = (await resposta.json().catch(() => ({}))) as {
    products?: {
      id: string
      description: string
      barcode: string | null
      internalCode: string
      salePriceCents: number
      costPriceCents: number
      stock: number
      photoId: string | null
    }[]
    error?: { message?: string }
  }

  if (!resposta.ok || json.products === undefined) {
    return { ok: false, error: json.error?.message ?? 'Não foi possível carregar o catálogo.' }
  }

  return {
    ok: true,
    /* Centavos para reais na borda: a tela de venda inteira trabalha em reais. */
    produtos: json.products.map((p) => ({
      id: p.id,
      codigo: p.internalCode,
      descricao: p.description,
      ean: p.barcode,
      precoVenda: p.salePriceCents / 100,
      precoCusto: p.costPriceCents / 100,
      estoque: p.stock,
      fotoId: p.photoId,
    })),
  }
}

/* -------------------------------------------------------------------------- */
/* Emissao da nota — NR-042, RF-045, RF-054                                    */
/* -------------------------------------------------------------------------- */

export type EstadoDaNota =
  /** Nunca pedida. */
  (
    | { status: 'pending' }
    /** Pedida e sem resposta. `isWithdrawn`: o estorno parou os envios — TRI-038. */
    | { status: 'processing'; requestedAt: string; isWithdrawn: boolean }
    | { status: 'authorized'; accessKey: string; number: number; danfeUrl: string }
    | { status: 'contingency'; accessKey: string; number: number; reason: string }
    | { status: 'rejected'; rejection: { code: string; message: string } }
    /** Emitida e desfeita: a venda nao tem uma segunda NFC-e — NR-265. */
    | { status: 'cancelled' }
  ) & {
    /** Onde o servidor emite — NR-264. */
    environment?: AmbienteFiscal
  }

/**
 * Pede a nota da venda — RF-045.
 *
 * O servidor ENFILEIRA e responde 202: a venda nao espera a SEFAZ (RNF-004).
 * Por isso o retorno de sucesso e "na fila", e nao "emitida" — dizer emitida
 * aqui seria afirmar um documento que ainda nao existe.
 *
 * A recusa por classificacao (RF-046) chega com o NOME dos produtos que faltam,
 * e a tela mostra a mensagem inteira: e ela que manda o lojista ao lugar certo.
 */
export async function pedirNota(
  vendaId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  let resposta: Response
  try {
    resposta = await bffFetch(`/api/vendas/${vendaId}/nota`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
    })
  } catch {
    return { ok: false, error: 'Sem conexão. A venda está registrada — tente a nota de novo.' }
  }

  if (resposta.ok) return { ok: true }

  const corpo = (await resposta.json().catch(() => ({}))) as { error?: { message?: string } }
  return { ok: false, error: corpo.error?.message ?? 'Não foi possível pedir a nota.' }
}

/** O estado fiscal da venda — RF-054. */
export async function estadoDaNota(vendaId: string): Promise<EstadoDaNota | null> {
  try {
    const r = await bffFetch(`/api/vendas/${vendaId}/nota`, {
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
    })
    if (!r.ok) return null
    return (await r.json()) as EstadoDaNota
  } catch {
    return null
  }
}

/** O que a venda mostra da NFC-e que nao esta valendo, e o que da para fazer. */
export type NfceView = {
  readonly badge: { readonly tone: 'danger' | 'warning'; readonly label: string } | null
  readonly text: string
  /** O rotulo do botao de pedir a nota. `null`: esta venda nao pede. */
  readonly action: string | null
  /** A nota existiu, e o XML dela continua sendo documento para o contador — TRI-041. */
  readonly hasXml?: true
}

/**
 * Traduz o estado da NFC-e para a tela — TRI-024.
 *
 * "Nenhuma NFC-e emitida" so aparece quando o servidor disse que nada foi pedido, ou
 * quando a venda estornada ficou mesmo sem nota. A pedida e sem resposta diz que esta
 * a caminho: lida como "nenhuma", ela era pedida de novo ou esquecida.
 */
export function describeNfce(
  state: Exclude<EstadoDaNota, { status: 'authorized' | 'contingency' }> | null,
  isSaleReversed: boolean,
): NfceView {
  const offer = (label: string) => (isSaleReversed ? null : label)

  if (state === null) {
    return {
      badge: null,
      text: 'Não foi possível consultar a NFC-e desta venda agora. Abra a venda de novo daqui a pouco.',
      action: offer('Emitir NFC-e'),
    }
  }

  if (state.status === 'processing') {
    const requested = `Pedida em ${formatDateTime(state.requestedAt)}.`
    const badge = { tone: 'warning', label: 'NFC-e em processamento' } as const
    if (!state.isWithdrawn) {
      return {
        badge,
        text: `${requested} Ela sai sozinha assim que a SEFAZ responder: não precisa pedir de novo.`,
        action: offer('Tentar agora'),
      }
    }
    return {
      badge,
      text: isSaleReversed
        ? `${requested} A venda foi estornada, e nada mais é enviado. Falta a SEFAZ confirmar que a nota não saiu.`
        : `${requested} Os envios estão parados por causa do estorno. Tente o estorno de novo ou continue a emissão.`,
      action: offer('Continuar a emissão'),
    }
  }

  if (state.status === 'cancelled') {
    return { badge: null, text: 'NFC-e cancelada.', action: null, hasXml: true }
  }

  if (state.status === 'rejected' && !isSaleReversed) {
    return {
      badge: { tone: 'danger', label: 'NFC-e recusada' },
      text: state.rejection.message,
      action: 'Tentar de novo',
    }
  }

  return {
    badge: null,
    text: 'Nenhuma NFC-e emitida para esta venda.',
    action: offer('Emitir NFC-e'),
  }
}

/** A NFC-e que acabou de sair (autorizada ou em contingencia). */
export type NfceEmitida = {
  numero: number
  chave: string
  /** Vazio em contingencia: o PDF so existe depois da SEFAZ. */
  url: string
  ambiente: AmbienteFiscal | null
  isInContingency: boolean
}

const TENTATIVAS_DA_NOTA = 12

/**
 * Pede a NFC-e e acompanha ate a SEFAZ responder — RF-045, NR-265.
 *
 * NFC-e e sincrona no provedor, entao a resposta costuma vir na primeira ou
 * segunda tentativa: o que se espera aqui e o worker tirar o job da fila. Doze
 * tentativas de um segundo cobrem uma fila ocupada sem prender a tela.
 *
 * Desistir NAO e erro de emissao: a nota pode sair depois, e a venda ja esta
 * registrada. A mensagem diz "ainda processando" e onde conferir — dizer
 * "falhou" mandaria o lojista procurar um defeito que nao existe.
 *
 * Usada pelo PDV e pelo detalhe da venda, para os dois mostrarem o mesmo.
 */
export async function emitirNfce(
  vendaId: string,
  esperaMs = 1_000,
): Promise<
  | { ok: true; nota: NfceEmitida }
  /** `isPending`: pedida, e ainda sem resposta. */
  | { ok: false; error: string; isPending?: true }
> {
  const pedido = await pedirNota(vendaId)
  /* A recusa por classificacao (RF-046) chega com o NOME dos produtos que
     faltam: a mensagem vai inteira. */
  if (!pedido.ok) return pedido

  for (let tentativa = 0; tentativa < TENTATIVAS_DA_NOTA; tentativa += 1) {
    const atual = await estadoDaNota(vendaId)
    if (atual?.status === 'rejected') return { ok: false, error: atual.rejection.message }
    if (atual?.status === 'authorized' || atual?.status === 'contingency') {
      return { ok: true, nota: paraNfceEmitida(atual) }
    }
    await new Promise((r) => setTimeout(r, esperaMs))
  }

  return {
    ok: false,
    isPending: true,
    error:
      'A nota ainda está sendo processada. A venda está registrada — confira o estado dela em Vendas daqui a pouco.',
  }
}

export const paraNfceEmitida = (
  e: Extract<EstadoDaNota, { status: 'authorized' | 'contingency' }>,
): NfceEmitida => ({
  numero: e.number,
  chave: e.accessKey,
  url: e.status === 'authorized' ? e.danfeUrl : '',
  ambiente: e.environment ?? null,
  isInContingency: e.status === 'contingency',
})

/**
 * Pede ao servidor que confira as notas em contingencia — RF-053.
 *
 * Silenciosa de proposito: e uma atualizacao de fundo, e falhar nela nao muda
 * nada do que o lojista veio fazer. O estado de cada nota continua vindo de
 * `estadoDaNota`.
 */
export async function reconciliarContingencia(): Promise<void> {
  await bffFetch('/api/vendas/notas/reconciliar', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    credentials: 'same-origin',
  }).catch(() => undefined)
}

/**
 * Baixa o XML da nota da venda — RNF-037, NR-267. `nota` e a NFC-e, `nfse` a de
 * servico. O arquivo sai do nosso banco, e nao do provedor: e a copia que a lei
 * manda guardar.
 */
export async function baixarXmlDaNota(
  vendaId: string,
  qual: 'nota' | 'nfse',
): Promise<{ ok: true } | { ok: false; erro: string }> {
  return baixarArquivo(
    `/api/vendas/${encodeURIComponent(vendaId)}/${qual}/xml`,
    `${qual === 'nota' ? 'nfce' : 'nfse'}.xml`,
    'Não foi possível baixar o XML.',
  )
}

/* ===================== NFS-e nacional — NR-242 ===================== */

/**
 * A NFS-e da venda, como o servidor devolve — NR-241. A nota e assincrona:
 * `processing` e o estado normal logo depois do pedido, ate o Ambiente
 * Nacional responder.
 */
export type NfseDaVenda = {
  /** Onde a nota saiu — NR-264. */
  environment: AmbienteFiscal
  status: 'processing' | 'authorized' | 'rejected' | 'cancelled'
  amountCents: number
  discountCents: number
  description: string
  number: string | null
  accessKey: string | null
  danfseUrl: string | null
  publicUrl: string | null
  rejection: { code: string; message: string } | null
  requestedAt: string
  issuedAt: string | null
  cancelledAt: string | null
}

/**
 * Pede a NFS-e dos servicos da venda. O servidor confere o cadastro (Codigo
 * de Tributacao Nacional, cidade) e devolve a mensagem que diz onde corrigir.
 */
export async function pedirNfse(
  vendaId: string,
): Promise<{ ok: true; nfse: NfseDaVenda } | { ok: false; error: string }> {
  const r = await pedir<NfseDaVenda>(`/api/vendas/${encodeURIComponent(vendaId)}/nfse`, {
    method: 'POST',
  })
  return r.ok ? { ok: true, nfse: r.dados } : { ok: false, error: r.erro }
}

/** O estado da NFS-e. `null` quando nunca foi pedida; `undefined` se a consulta falhou. */
export async function estadoDaNfse(vendaId: string): Promise<NfseDaVenda | null | undefined> {
  const r = await pedir<{ serviceInvoice: NfseDaVenda | null }>(
    `/api/vendas/${encodeURIComponent(vendaId)}/nfse`,
  )
  return r.ok ? r.dados.serviceInvoice : undefined
}

/** Cancela a NFS-e autorizada. A justificativa tem no minimo 15 caracteres. */
export async function cancelarNfse(
  vendaId: string,
  justificativa: string,
): Promise<{ ok: true; nfse: NfseDaVenda } | { ok: false; error: string }> {
  const r = await pedir<NfseDaVenda>(
    `/api/vendas/${encodeURIComponent(vendaId)}/nfse/cancelamento`,
    { method: 'POST', body: JSON.stringify({ reason: justificativa.trim() }) },
  )
  return r.ok ? { ok: true, nfse: r.dados } : { ok: false, error: r.erro }
}
