/**
 * ============================================================================
 * PONTOS DE INTEGRACAO — VENDAS / PDV
 * ============================================================================
 *
 * O que ja e de VERDADE — fala com a api que existe desde a NR-027/NR-042:
 *
 *  | Funcao                 | Endpoint                  | Disparo             |
 *  |------------------------|----------------------------|--------------------|
 *  | fecharVenda            | POST /sales                | fim do carrinho    |
 *  | listarHistoricoDeVendas| GET  /sales?...            | tela de vendas     |
 *  | situacaoCertificado    | GET  /empresa/credenciais-fiscais | etapa fiscal|
 *  | pedirNota              | POST /vendas/:id/nota      | etapa fiscal       |
 *  | estadoDaNota           | GET  /vendas/:id/nota      | polling da nota    |
 *  | reconciliarContingencia| POST /vendas/notas/reconciliar | abrir a etapa |
 *
 * A cobranca Pix com QR no balcao ainda nao existe: no app, o Pix e
 * REGISTRADO, como o cartao (ADR-0004). Volta quando a conta Asaas existir.
 *
 * O SERVIDOR E QUEM FECHA A VENDA. O carrinho vive no aparelho so ate o
 * fechamento; a partir dai, preco, imposto, taxa e estoque sao calculados
 * e gravados no servidor. Confiar no total que o app mandou permitiria
 * alterar preco por fora.
 */

import {
  SALE_WITHOUT_ANSWER,
  saleConflictSchema,
  type AmbienteFiscal,
  type SaleConflict,
} from '@na-regua/contracts'
import { isSaleRefusal } from '@na-regua/contracts/sale-usage'
import { stockWarningNotice, type StockWarning } from '@na-regua/contracts/stock-warning-notice'
import { taxaDaForma, type TabelaDeTaxas } from './taxas-api'
import { chamarApi } from './api'
import { formatDateTime } from './format'
import type { FormaPagamento, Produto } from './types'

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

  /* Em CENTAVOS, como no web: 10% de R$ 33,33 sao R$ 3,333, e sem arredondar a
     tela mostrava um valor e o servidor gravava outro (achado do QA). */
  const centavos = Math.round(Number((bruto * 100).toFixed(6)))

  /* Nunca deixa o desconto passar do subtotal — total negativo nao existe. */
  return Math.min(centavos / 100, subtotal)
}

export function totalCarrinho(itens: ItemCarrinho[], desconto: Desconto | null): number {
  const sub = subtotalCarrinho(itens)
  return sub - valorDesconto(sub, desconto)
}

export function paraItemCarrinho(
  produto: Pick<Produto, 'id' | 'codigo' | 'descricao' | 'precoVenda' | 'precoCusto' | 'estoque'>,
): ItemCarrinho {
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

/* -------------------------------------------------------------------------- */
/* Pagamento                                                                  */
/* -------------------------------------------------------------------------- */

export const FORMAS: {
  valor: FormaPagamento
  rotulo: string
  /**
   * Abre cobranca com QR — nenhuma, por enquanto. No balcao o pagamento e
   * registrado (ADR-0004): Pix na chave do lojista, cartao na maquininha.
   * Volta a ser `true` quando a cobranca Pix real do PDV existir.
   */
  online: boolean
}[] = [
  /* A taxa NAO mora aqui desde a DEC-027: cada loja configura a sua
     (`taxas-api.ts`), e o PDV le a mesma tabela que o servidor usa. */
  { valor: 'dinheiro', rotulo: 'Dinheiro', online: false },
  { valor: 'pix', rotulo: 'Pix', online: false },
  { valor: 'debito', rotulo: 'Débito', online: false },
  { valor: 'credito', rotulo: 'Crédito', online: false },
  { valor: 'carteira', rotulo: 'Carteira', online: false },
]

export type Pagamento = {
  id: string
  forma: FormaPagamento
  valor: number
  status: 'pendente' | 'confirmado' | 'falhou'
  /** So no credito. Ausente = a vista. */
  parcelas?: number
}

/**
 * Taxa cobrada pela operadora sobre um pagamento, em reais — a previsao. Quem
 * calcula o liquido de verdade e o servidor, com a MESMA tabela da loja.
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
/* Documentos fiscais — NR-042, RF-004, RF-045, RF-054                        */
/* -------------------------------------------------------------------------- */

/**
 * So NFC-e sai por aqui, ao lado do web.
 *
 * O tipo mantem `'nfse'` porque a FICHA (`NotaEmitida`, a lista de historico)
 * precisa poder representar as duas — mas nenhum botao desta tela pede NFS-e:
 * ela e documento MUNICIPAL, com outro endpoint e outra regra por cidade, e o
 * emissor que a loja tem (Focus NFe, DEC-004) so faz NFC-e. Oferecer o botao
 * seria prometer um documento que nao sai, e a descoberta viria com o cliente
 * esperando no balcao.
 */
export type TipoNotaFiscal = 'nfce' | 'nfse'
export type EstadoEmissao = 'ocioso' | 'processando' | 'emitida' | 'erro'

export type NotaEmitida = {
  tipo: TipoNotaFiscal
  numero: string
  chave: string
  /** Link do DANFE/PDF devolvido pelo provedor. Vazio em contingencia. */
  url: string
}

/**
 * Certificado digital da empresa — RF-004.
 *
 * Era `return 'ausente'` fixo: a tela SEMPRE mandava cadastrar certificado,
 * mesmo com um valido no banco, e o botao de emitir nunca aparecia no
 * celular. Agora pergunta ao servidor, como o web.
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
  const r = await chamarApi<{
    environment?: AmbienteFiscal
    hasCertificate: boolean
    certificateExpiresAt: string | null
  }>('/empresa/credenciais-fiscais')

  /* Sem conexao ou 4xx: tratar como ausente leva o lojista a tentar cadastrar
     de novo um certificado que ja existe, o que e chato mas seguro. Deixar
     emitir tambem nao serve — a emissao falharia adiante do mesmo jeito. */
  if (!r.ok) return { certificado: 'ausente', ambiente: null }
  const ambiente = r.dados.environment ?? null
  if (r.dados.hasCertificate !== true) return { certificado: 'ausente', ambiente }

  /*
   * Comparacao em AAAA-MM-DD, e nao com `Date`: os dois lados sao data pura, e
   * converter para instante traria o fuso de volta ao problema — um
   * certificado que vence hoje viraria "expirado" as 21h no Brasil.
   */
  const hoje = new Date()
  const dois = (n: number) => String(n).padStart(2, '0')
  const hojeIso = `${hoje.getFullYear()}-${dois(hoje.getMonth() + 1)}-${dois(hoje.getDate())}`

  return {
    certificado: (r.dados.certificateExpiresAt ?? '') < hojeIso ? 'expirado' : 'valido',
    ambiente,
  }
}

/**
 * Pede a nota da venda — RF-045.
 *
 * O servidor ENFILEIRA e responde 202: a venda nao espera a SEFAZ (RNF-004).
 * O retorno de sucesso e "entrou na fila", nao "emitida" — dizer emitida aqui
 * afirmaria um documento que ainda nao existe. A recusa por classificacao
 * (RF-046) chega com o NOME dos produtos que faltam, e a tela mostra a
 * mensagem inteira: e ela que manda o lojista ao lugar certo.
 */
export async function pedirNota(
  vendaId: string,
): Promise<{ ok: true } | { ok: false; erro: string }> {
  const r = await chamarApi(`/vendas/${vendaId}/nota`, { method: 'POST' })

  return r.ok ? { ok: true } : { ok: false, erro: r.message }
}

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

/** O estado fiscal da venda — RF-054. `null` quando a consulta falha. */
export async function estadoDaNota(vendaId: string): Promise<EstadoDaNota | null> {
  const r = await chamarApi<EstadoDaNota>(`/vendas/${vendaId}/nota`)
  return r.ok ? r.dados : null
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
}

const TENTATIVAS_DA_NOTA = 12

/**
 * Pede a NFC-e e acompanha ate a SEFAZ responder — RF-045, NR-265. A mesma do
 * web.
 *
 * NFC-e e sincrona no provedor: doze tentativas de um segundo cobrem uma fila
 * ocupada sem prender a tela. Desistir nao e erro de emissao — a nota pode sair
 * depois, e a venda ja esta registrada —, e a mensagem diz onde conferir.
 */
export async function emitirNfce(
  vendaId: string,
  esperaMs = 1_000,
): Promise<
  | { ok: true; nota: NfceEmitida }
  /** `isPending`: pedida, e ainda sem resposta. */
  | { ok: false; erro: string; isPending?: true }
> {
  const pedido = await pedirNota(vendaId)
  if (!pedido.ok) return pedido

  for (let tentativa = 0; tentativa < TENTATIVAS_DA_NOTA; tentativa += 1) {
    const atual = await estadoDaNota(vendaId)
    if (atual?.status === 'rejected') return { ok: false, erro: atual.rejection.message }
    if (atual?.status === 'authorized' || atual?.status === 'contingency') {
      return { ok: true, nota: paraNfceEmitida(atual) }
    }
    await new Promise((r) => setTimeout(r, esperaMs))
  }

  return {
    ok: false,
    isPending: true,
    erro: 'A nota ainda está sendo processada. Confira o estado dela em Vendas daqui a pouco.',
  }
}

export const paraNfceEmitida = (
  e: Extract<EstadoDaNota, { status: 'authorized' | 'contingency' }>,
): NfceEmitida => ({
  numero: e.number,
  chave: e.accessKey,
  url: e.status === 'authorized' ? e.danfeUrl : '',
  ambiente: e.environment ?? null,
})

/**
 * Pede ao servidor que confira as notas em contingencia — RF-053.
 *
 * Silenciosa de proposito: e uma atualizacao de fundo, e falhar nela nao muda
 * nada do que o lojista veio fazer. O estado de cada nota continua vindo de
 * `estadoDaNota`.
 */
export async function reconciliarContingencia(): Promise<void> {
  await chamarApi('/vendas/notas/reconciliar', { method: 'POST' }).catch(() => undefined)
}

/* -------------------------------------------------------------------------- */
/* Historico                                                                  */
/* -------------------------------------------------------------------------- */

export type VendaHistorico = {
  id: string
  numero: string
  data: string
  clienteNome: string
  itens: {
    /** Nulo em item avulso: sem produto, nao volta ao estoque nem se devolve. */
    produtoId: string | null
    descricao: string
    quantidade: number
    precoUnitario: number
    /** Quantas unidades ja voltaram numa devolucao parcial. */
    devolvido: number
  }[]
  subtotal: number
  desconto: number
  total: number
  pagamentos: { forma: FormaPagamento; valor: number }[]
  valorLiquido: number
  imposto: number
  nota: {
    tipo: TipoNotaFiscal
    numero: string
    ambiente: AmbienteFiscal | null
    /** Saiu, e falta a SEFAZ autorizar — TRI-043. */
    isInContingency: boolean
  } | null
  status: 'concluida' | 'estornada'
  /** Quanto ja foi devolvido em devolucoes parciais, em reais. */
  devolvidoValor: number
  /** Troco devolvido em dinheiro — NR-156. */
  troco: number
}

/** A forma de pagamento como o servidor a chama, de volta ao vocabulario da tela. */
const FORMA_DA_API: Record<string, FormaPagamento> = {
  cash: 'dinheiro',
  pix: 'pix',
  debit: 'debito',
  credit: 'credito',
  wallet: 'carteira',
}

type VendaDaApi = {
  id: string
  number: number
  soldAt: string
  customerName: string | null
  status: 'open' | 'settled' | 'cancelled' | 'returned'
  grossAmountCents: number
  discountCents: number
  netAmountCents: number
  taxAmountCents: number
  refundedAmountCents: number
  changeCents?: number
  items: {
    productId: string | null
    description: string
    quantity: number
    unitPriceCents: number
    returnedQuantity: number
  }[]
  payments: { method: string; amountCents: number }[]
  invoiceNumber: number | null
  invoiceAccessKey: string | null
  invoiceEnvironment?: AmbienteFiscal | null
  isInvoiceInContingency?: boolean
}

export type FiltroDoHistorico = {
  termo?: string
  /** AAAA-MM-DD; ausente = sem limite. */
  de?: string
  ate?: string
  pagina?: number
  /** Ausente = a pagina da tela. O assistente pede mais de uma vez so. */
  porPagina?: number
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
  ticketMedio: number | null
}

/** Mais que a pagina do web: no celular a lista rola, e "carregar mais" pede menos toques. */
const VENDAS_POR_PAGINA = 30

/**
 * O historico de vendas — RF-036, US-021, `GET /sales`.
 *
 * Busca, periodo e paginas no SERVIDOR, como no web. O resumo do topo
 * (faturamento, liquido, ticket) tambem vem de la, sobre o filtro inteiro —
 * somar so a pagina carregada daria um faturamento que muda conforme a pessoa
 * rola a tela.
 */
export async function listarHistoricoDeVendas(
  filtro: FiltroDoHistorico = {},
): Promise<
  | { ok: true; vendas: VendaHistorico[]; total: number; resumo: ResumoDoHistorico }
  | { ok: false; erro: string }
> {
  const query = new URLSearchParams({
    page: String(filtro.pagina ?? 1),
    pageSize: String(filtro.porPagina ?? VENDAS_POR_PAGINA),
  })
  const termo = filtro.termo?.trim() ?? ''
  if (termo !== '') query.set('q', termo)
  if (filtro.de) query.set('from', filtro.de)
  if (filtro.ate) query.set('to', filtro.ate)

  const r = await chamarApi<{
    sales: VendaDaApi[]
    total: number
    summary: {
      salesCount: number
      grossCents: number
      netAfterFeesCents: number
      cardFeeCents?: number
      discountCents?: number
      taxCents?: number
      averageTicketCents: number | null
    }
  }>(`/sales?${query.toString()}`)

  if (!r.ok) return { ok: false, erro: r.message }

  return {
    ok: true,
    total: r.dados.total,
    resumo: {
      quantidade: r.dados.summary.salesCount,
      faturamento: r.dados.summary.grossCents / 100,
      liquido: r.dados.summary.netAfterFeesCents / 100,
      descontos: (r.dados.summary.discountCents ?? 0) / 100,
      tarifas: (r.dados.summary.cardFeeCents ?? 0) / 100,
      impostos: (r.dados.summary.taxCents ?? 0) / 100,
      ticketMedio:
        r.dados.summary.averageTicketCents === null
          ? null
          : r.dados.summary.averageTicketCents / 100,
    },
    vendas: r.dados.sales.map((v) => ({
      id: v.id,
      numero: String(v.number),
      data: v.soldAt,
      /* Venda sem cliente identificado e caminho normal no balcao (RF-009) —
         o rotulo diz isso, em vez de deixar a linha sem contraparte. */
      clienteNome: v.customerName ?? 'Venda sem cliente',
      itens: v.items.map((i) => ({
        produtoId: i.productId,
        descricao: i.description,
        quantidade: i.quantity,
        precoUnitario: i.unitPriceCents / 100,
        devolvido: i.returnedQuantity,
      })),
      subtotal: v.grossAmountCents / 100,
      desconto: v.discountCents / 100,
      total: (v.grossAmountCents - v.discountCents) / 100,
      pagamentos: v.payments.map((p) => ({
        forma: FORMA_DA_API[p.method] ?? 'dinheiro',
        valor: p.amountCents / 100,
      })),
      valorLiquido: v.netAmountCents / 100,
      imposto: v.taxAmountCents / 100,
      /* `nfse` nunca aparece aqui: o emissor da loja so faz NFC-e (DEC-004). */
      nota:
        v.invoiceNumber === null
          ? null
          : {
              tipo: 'nfce',
              numero: String(v.invoiceNumber),
              ambiente: v.invoiceEnvironment ?? null,
              isInContingency: v.isInvoiceInContingency ?? false,
            },
      /* Devolvida por inteiro conta como estornada: nada dela ficou vendido. */
      status: v.status === 'returned' || v.status === 'cancelled' ? 'estornada' : 'concluida',
      devolvidoValor: v.refundedAmountCents / 100,
      troco: (v.changeCents ?? 0) / 100,
    })),
  }
}

/**
 * Cancela a venda — RF-043, `POST /sales/:id/cancelar`.
 *
 * Uma transacao no servidor: o estoque volta, os recebiveis sao cancelados e a
 * venda fica marcada. O motivo e obrigatorio (minimo 3 caracteres) e fica na
 * trilha — e a resposta para "por que o faturamento de ontem mudou".
 */
export async function estornarVenda(
  id: string,
  motivo: string,
): Promise<{ ok: true } | { ok: false; erro: string }> {
  const r = await chamarApi<undefined>(`/sales/${encodeURIComponent(id)}/cancelar`, {
    method: 'POST',
    body: { reason: motivo.trim() },
  })
  return r.ok ? { ok: true } : { ok: false, erro: r.message }
}

/** A justificativa da SEFAZ para cancelar nota tem no minimo 15 caracteres. */
export const JUSTIFICATIVA_MINIMA = 15

/**
 * Cancela a NFC-e da venda — RF-050, RF-051, `POST /vendas/:id/nota/cancelamento`.
 *
 * E o passo que libera estorno e devolucao de venda com nota. So dentro de 30
 * minutos da autorizacao; fora disso o servidor recusa e diz o que fazer.
 */
export async function cancelarNota(
  vendaId: string,
  justificativa: string,
): Promise<{ ok: true } | { ok: false; erro: string }> {
  const r = await chamarApi<undefined>(`/vendas/${encodeURIComponent(vendaId)}/nota/cancelamento`, {
    method: 'POST',
    body: { reason: justificativa.trim() },
  })
  return r.ok ? { ok: true } : { ok: false, erro: r.message }
}

/** O que a devolucao fez com o dinheiro, em reais. */
export type ResultadoDaDevolucao = {
  devolvido: number
  /** Sai do caixa: entregar ao cliente. */
  entregarAoCliente: number
  /** Estava em aberto (fiado, parcelas): so deixa de ser recebido. */
  deixaDeReceber: number
}

/**
 * Devolve parte da venda — RF-044, `POST /sales/:id/devolucao`.
 *
 * A tela diz produtos e quantidades; o valor quem calcula e o servidor,
 * proporcional ao que o cliente pagou.
 */
export async function devolverItens(
  vendaId: string,
  motivo: string,
  itens: { produtoId: string; quantidade: number }[],
): Promise<{ ok: true; dados: ResultadoDaDevolucao } | { ok: false; erro: string }> {
  const r = await chamarApi<{
    refundCents: number
    paidBackCents: number
    uncollectedCents: number
  }>(`/sales/${encodeURIComponent(vendaId)}/devolucao`, {
    method: 'POST',
    body: {
      reason: motivo.trim(),
      items: itens.map((i) => ({ productId: i.produtoId, quantity: i.quantidade })),
    },
  })
  if (!r.ok) return { ok: false, erro: r.message }
  return {
    ok: true,
    dados: {
      devolvido: r.dados.refundCents / 100,
      entregarAoCliente: r.dados.paidBackCents / 100,
      deixaDeReceber: r.dados.uncollectedCents / 100,
    },
  }
}

/* -------------------------------------------------------------------------- */
/* Fechamento da venda contra a api — NR-071, RF-036, RNF-043                 */
/* -------------------------------------------------------------------------- */

/**
 * O metodo como o contrato o chama.
 *
 * A tela usa portugues (`dinheiro`, `carteira`); o contrato usa o vocabulario
 * do glossario (`cash`, `wallet`). A traducao acontece AQUI, na borda, e nao
 * espalhada — senao cada tela inventa a sua e uma delas erra.
 */
const METODO: Record<FormaPagamento, 'cash' | 'pix' | 'debit' | 'credit' | 'wallet'> = {
  dinheiro: 'cash',
  pix: 'pix',
  debito: 'debit',
  credito: 'credit',
  carteira: 'wallet',
}

/**
 * A venda como o servidor a gravou — US-020.
 *
 * Todos os valores vem da RESPOSTA, nenhum e recalculado aqui. O imposto usa a
 * aliquota da empresa e a tarifa usa a tabela do cadastro; refazer essa conta
 * no celular daria dois numeros para a mesma venda, e o que o lojista veria
 * dependeria de qual tela ele abriu.
 */
export type VendaRegistrada = {
  readonly id: string
  readonly numero: number
  readonly brutoCentavos: number
  readonly custoCentavos: number
  readonly impostoCentavos: number
  readonly tarifaCentavos: number
  readonly liquidoCentavos: number
  readonly trocoCentavos: number
  /** `true` quando o servidor devolveu uma venda que JA existia — RNF-043. */
  readonly reenvio: boolean
  /** Vendeu sem saldo, e as vezes so o servidor sabia — RF-028. */
  readonly avisoDeEstoque: string | null
}

/**
 * Margem sobre o bruto, em pontos — RF-042.
 *
 * Liquido menos custo, sobre o bruto. `null` quando nao houve bruto: dividir
 * por zero daria `Infinity`, e "margem: Infinity%" e pior que "—".
 */
export function margemEmPontos(v: VendaRegistrada): number | null {
  if (v.brutoCentavos === 0) return null
  return Math.round(((v.liquidoCentavos - v.custoCentavos) / v.brutoCentavos) * 100 * 10) / 10
}

export type ResultadoFecharVenda =
  | { readonly ok: true; readonly venda: VendaRegistrada }
  | {
      readonly ok: false
      readonly erro: string
      /** O servidor respondeu que nao gravou. Ausente = pode haver venda gravada. */
      readonly foiRecusada?: true
      /** Ninguem sabe se entrou: a mensagem nao pode dizer que nao. */
      readonly semResposta?: true
      /** Ja existe uma venda no lugar desta — TRI-017, TRI-023. */
      readonly conflito?: SaleConflict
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

/** Tira o que foi vendido e deixa o que entrou no carrinho durante o fechamento. */
export function semOsVendidos(
  itens: readonly ItemCarrinho[],
  vendidos: readonly ItemCarrinho[],
): ItemCarrinho[] {
  return itens.flatMap((i) => {
    const vendida = vendidos.find((v) => v.produtoId === i.produtoId)?.quantidade ?? 0
    return i.quantidade > vendida ? [{ ...i, quantidade: i.quantidade - vendida }] : []
  })
}

/**
 * Fecha a venda — RF-036, RNF-043.
 *
 * ## Sobre `chaveDeIdempotencia`
 *
 * Ela e PARAMETRO, e nao gerada aqui dentro, e essa e a decisao que faz a
 * idempotencia funcionar. Se fosse gerada a cada chamada, o reenvio depois de
 * uma falha de rede criaria uma SEGUNDA venda — com segundo estoque baixado e
 * segundo recebivel — e o cabecalho existiria sem proteger nada, que e pior que
 * nao te-lo, porque parece protegido.
 *
 * Quem chama gera a chave uma vez, quando o operador confirma, e reusa em toda
 * tentativa daquele fechamento.
 *
 * O total daqui NAO e enviado: o servidor recalcula preco, imposto e taxa a
 * partir do cadastro. O que a tela mostrou e referencia para o operador, nao
 * fonte da verdade — se divergir, quem esta certo e o servidor.
 */
export async function fecharVenda(
  itens: ItemCarrinho[],
  pagamentos: Pagamento[],
  chaveDeIdempotencia: string,
  opcoes: { clienteId?: string; descontoCentavos?: number; orcamentoId?: string } = {},
): Promise<ResultadoFecharVenda> {
  const r = await chamarApi<{
    sale: {
      id: string
      number: number
      grossAmountCents: number
      costAmountCents: number
      taxAmountCents: number
      cardFeeAmountCents: number
      netAmountCents: number
      changeCents: number
    }
    replayed: boolean
    stockWarnings?: StockWarning[]
  }>('/sales', {
    method: 'POST',
    idempotencyKey: chaveDeIdempotencia,
    body: {
      ...(opcoes.clienteId === undefined ? {} : { customerId: opcoes.clienteId }),
      items: itens.map((i) => ({
        productId: i.produtoId,
        quantity: i.quantidade,
        /* Centavos inteiros na borda — RNF-044. */
        unitPriceCents: Math.round(i.precoUnitario * 100),
      })),
      payments: pagamentos.map((p) => ({
        method: METODO[p.forma],
        amountCents: Math.round(p.valor * 100),
        /* 1x vai sem o campo: a vista e a ausencia de parcelamento no contrato. */
        ...(p.forma === 'credito' && (p.parcelas ?? 1) > 1 ? { installments: p.parcelas } : {}),
      })),
      ...(opcoes.descontoCentavos === undefined ? {} : { discountCents: opcoes.descontoCentavos }),
      /* O servidor grava a venda e fecha o orcamento juntos — TRI-023. */
      ...(opcoes.orcamentoId === undefined ? {} : { quoteId: opcoes.orcamentoId }),
    },
  })

  if (!r.ok) {
    /* `INTERNAL` e resposta da api: a transacao foi desfeita. Os outros 5xx sao
       do caminho, e a venda pode ter entrado. */
    if (r.status === 0 || (r.status >= 500 && r.code !== 'INTERNAL')) {
      return { ok: false, semResposta: true, erro: `Sem resposta. ${SALE_WITHOUT_ANSWER}` }
    }
    const conflito = saleConflictSchema.safeParse(
      (r.corpo as { error?: { details?: unknown } } | null)?.error?.details,
    )
    return {
      ok: false,
      erro: r.message,
      ...(isSaleRefusal(r.status) ? { foiRecusada: true as const } : {}),
      ...(conflito.success ? { conflito: conflito.data } : {}),
    }
  }

  return {
    ok: true,
    venda: {
      id: r.dados.sale.id,
      numero: r.dados.sale.number,
      brutoCentavos: r.dados.sale.grossAmountCents,
      custoCentavos: r.dados.sale.costAmountCents,
      impostoCentavos: r.dados.sale.taxAmountCents,
      tarifaCentavos: r.dados.sale.cardFeeAmountCents,
      liquidoCentavos: r.dados.sale.netAmountCents,
      trocoCentavos: r.dados.sale.changeCents,
      reenvio: r.dados.replayed,
      avisoDeEstoque: stockWarningNotice(r.dados.stockWarnings ?? []),
    },
  }
}

/**
 * O que ainda falta pagar — US-019.
 *
 * Devolve em centavos e pode ser NEGATIVO: pagaram a mais. So `dinheiro` vira
 * troco (RF-035); a mais no cartao ou no pix e erro de digitacao, e a tela
 * precisa distinguir os dois.
 */
export function faltaPagarCentavos(totalCentavos: number, pagamentos: Pagamento[]): number {
  const pago = pagamentos.reduce((soma, p) => soma + Math.round(p.valor * 100), 0)
  return totalCentavos - pago
}

/**
 * Uma chave por fechamento.
 *
 * `crypto.randomUUID` existe no Hermes do SDK 57. O prefixo nao e enfeite: no
 * log do servidor, uma chave que se identifica como vinda do PDV do celular
 * poupa a pergunta "de onde veio isto" quando alguem investigar um reenvio.
 */
export function novaChaveDeVenda(): string {
  return `pdv-${crypto.randomUUID()}`
}

/* ===================== NFS-e nacional — NR-242 ===================== */

/**
 * A NFS-e da venda, como o servidor devolve — NR-241. Assincrona:
 * `processing` e o estado normal logo depois do pedido.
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

/** Pede a NFS-e dos servicos da venda; a recusa diz o que falta e onde. */
export async function pedirNfse(
  vendaId: string,
): Promise<{ ok: true; nfse: NfseDaVenda } | { ok: false; erro: string }> {
  const r = await chamarApi<NfseDaVenda>(`/vendas/${encodeURIComponent(vendaId)}/nfse`, {
    method: 'POST',
  })
  return r.ok ? { ok: true, nfse: r.dados } : { ok: false, erro: r.message }
}

/** O estado da NFS-e. `null` quando nunca foi pedida; `undefined` se a consulta falhou. */
export async function estadoDaNfse(vendaId: string): Promise<NfseDaVenda | null | undefined> {
  const r = await chamarApi<{ serviceInvoice: NfseDaVenda | null }>(
    `/vendas/${encodeURIComponent(vendaId)}/nfse`,
  )
  return r.ok ? r.dados.serviceInvoice : undefined
}

/** Cancela a NFS-e autorizada, com a justificativa (minimo 15 caracteres). */
export async function cancelarNfse(
  vendaId: string,
  justificativa: string,
): Promise<{ ok: true; nfse: NfseDaVenda } | { ok: false; erro: string }> {
  const r = await chamarApi<NfseDaVenda>(
    `/vendas/${encodeURIComponent(vendaId)}/nfse/cancelamento`,
    { method: 'POST', body: { reason: justificativa.trim() } },
  )
  return r.ok ? { ok: true, nfse: r.dados } : { ok: false, erro: r.message }
}
