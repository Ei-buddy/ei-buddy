/**
 * ============================================================================
 * ASSISTENTE — perguntas prontas respondidas com os dados da loja
 * ============================================================================
 *
 * Quem responde e o agente (Buddy, ADR-0010), o mesmo do WhatsApp: a
 * pergunta vai para `POST /api/assistente/mensagens` -> `POST /agent/messages`
 * com a sessao do lojista (NR-254). Quando a instalacao nao tem modelo
 * configurado (a api responde `AGENT_NOT_CONFIGURED`), a frase e reconhecida aqui por
 * palavra-chave — e TODA resposta desse caminho sai das mesmas consultas que
 * as telas usam (historico de vendas, relatorios, catalogo, contas, DRE). Antes, metade das respostas lia `lib/mock-data`: o
 * QA perguntou "ranking dos clientes" e recebeu "Padaria Sol LTDA, 112
 * compras", que nao existia na loja. Numero inventado num assistente
 * financeiro e pior que "nao sei".
 *
 * Por isso a regra deste arquivo: se a resposta nao sai de uma consulta real,
 * ela diz que nao sabe e aponta a tela — nunca preenche com exemplo.
 *
 * O HISTORICO FICA NO SERVIDOR. O agente guarda a conversa por loja e por
 * pessoa (NR-062) e resolve pronome ("o que ele comprou") com ela. O
 * `Contexto` daqui so serve ao caminho por palavra-chave.
 *
 * ACAO SEMPRE CONFIRMA. Consulta responde direto. O que grava, o agente
 * propoe e espera o "sim" (NR-061): a tela desenha os botoes, e o clique
 * manda a resposta como mensagem. No caminho por palavra-chave nada grava: a
 * resposta leva para a tela que faz.
 */

import { bffFetch } from './bff-fetch'
import {
  carregarFaturamento,
  carregarRankingDeClientes,
  carregarRankingDeProdutos,
} from './relatorios-api'
import { carregarCatalogo, type NivelDeEstoque, type ProdutoDoCatalogo } from './catalogo-api'
import {
  carregarContasAPagar,
  carregarContasAReceber,
  type ContaAPagar,
  type ContaAReceber,
} from './financeiro-api'
import { carregarDre, carregarPlano, type ContaContabil, type Dre } from './contabilidade-api'
import {
  comprasDoCliente,
  listarClientes,
  pendenciasDoCliente,
  type ClienteDaLista,
  type CompraCliente,
  type PendenciaCliente,
} from './clientes-api'
import { carregarHistorico, type PaginaDoHistorico } from './vendas-api'
import { daysUntil, diaLocal, formatMoney } from './format'
import { pedir, type Resultado } from './http'
import { plural, quantos } from './plural'

/* -------------------------------------------------------------------------- */
/* Modelo de conversa                                                         */
/* -------------------------------------------------------------------------- */

export type Canal = 'app' | 'whatsapp'

/** Bloco rico dentro de uma resposta — a tela decide como desenhar. */
export type BlocoResposta =
  | { tipo: 'texto'; texto: string }
  | {
      tipo: 'tabela'
      titulo: string
      colunas: string[]
      linhas: string[][]
    }
  | {
      tipo: 'lista'
      titulo: string
      itens: { rotulo: string; valor: string; destaque?: boolean }[]
    }
  | {
      tipo: 'indicador'
      rotulo: string
      valor: string
      apoio?: string
    }
  | {
      tipo: 'confirmacao'
      pergunta: string
      /**
       * `abrir_cadastro_cliente`, `cancelar`, uma rota `/app/...` para abrir,
       * ou `responder:<texto>` — o texto vai ao agente como mensagem.
       */
      acao: string
      /** O que o "Agora nao" faz. Ausente = `cancelar`, so na tela. */
      acaoRecusar?: string
      /** A proposta do agente a que os botoes respondem. */
      confirmationId?: string
    }

export type Mensagem = {
  id: string
  autor: 'usuario' | 'assistente'
  canal: Canal
  texto: string
  blocos?: BlocoResposta[]
  data: string
}

/**
 * Memoria de curto prazo da conversa.
 *
 * Guarda a ultima entidade citada para resolver pronome: perguntar
 * "o que ele comprou" logo depois de falar de um cliente precisa
 * funcionar, senao a conversa vira uma sequencia de comandos soltos.
 */
export type Contexto = {
  clienteId: string | null
  clienteNome: string | null
  produtoId: string | null
  produtoNome: string | null
}

export const CONTEXTO_VAZIO: Contexto = {
  clienteId: null,
  clienteNome: null,
  produtoId: null,
  produtoNome: null,
}

export type Resposta = {
  texto: string
  blocos: BlocoResposta[]
  contexto: Contexto
  intencao: string
}

/* -------------------------------------------------------------------------- */
/* Aprendizado                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Registro de uso, base para personalizar sugestoes depois.
 *
 * SUBSTITUIR POR: POST /assistente/uso — o servidor agrega por usuario e
 * devolve os comandos mais usados para ordenar os chips. Guardar isto no
 * navegador nao serve: a mesma pessoa usa o WhatsApp e outro aparelho.
 */
export type RegistroUso = {
  intencao: string
  texto: string
  data: string
}

const usoDaSessao: RegistroUso[] = []

export function registrarUso(intencao: string, texto: string): void {
  usoDaSessao.push({ intencao, texto, data: new Date().toISOString() })
}

/**
 * Se a mensagem pode virar chip de "Voce costuma perguntar" — NR-254.
 *
 * Chip e atalho para PERGUNTA. Nao entram:
 * - a resposta de um botao de proposta ("Sim, pode confirmar.", "Nao,
 *   cancela."): repetida depois, responderia a uma proposta que ja nao existe;
 * - a mensagem que gerou proposta: e um pedido de gravacao, nao algo que se
 *   repete com um toque;
 * - a que falhou: o chip ensinaria a repetir o erro.
 */
export function viraSugestao(intencao: string, origem: 'digitada' | 'botao'): boolean {
  if (origem === 'botao') return false
  return intencao !== 'agente:confirmacao' && intencao !== 'agente:falha'
}

/** Comandos mais repetidos nesta sessao — prototipo do ranking real. */
export function comandosMaisUsados(limite = 3): string[] {
  const contagem = new Map<string, number>()
  for (const r of usoDaSessao) {
    contagem.set(r.texto, (contagem.get(r.texto) ?? 0) + 1)
  }
  return [...contagem.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limite)
    .map(([texto]) => texto)
}

/* -------------------------------------------------------------------------- */
/* Fontes de dados                                                            */
/* -------------------------------------------------------------------------- */

/**
 * As consultas de que o assistente precisa — as MESMAS das telas.
 *
 * Injetadas, e nao importadas direto no corpo das respostas, para o teste
 * poder dizer "a loja tem estes dados" e conferir que a resposta repete
 * exatamente eles.
 */
export type FontesDoAssistente = {
  historico: (de: string, ate: string, porPagina: number) => Promise<Resultado<PaginaDoHistorico>>
  faturamento: typeof carregarFaturamento
  rankingDeClientes: typeof carregarRankingDeClientes
  rankingDeProdutos: typeof carregarRankingDeProdutos
  catalogo: (estoque: NivelDeEstoque) => Promise<Resultado<ProdutoDoCatalogo[]>>
  contasAPagar: () => Promise<Resultado<ContaAPagar[]>>
  contasAReceber: () => Promise<Resultado<ContaAReceber[]>>
  dre: (from: string, to: string) => Promise<Resultado<Dre>>
  plano: () => Promise<Resultado<ContaContabil[]>>
  clientes: (opcoes: {
    termo?: string
    filtro?: 'todos' | 'inativos' | 'fiado'
  }) => Promise<Resultado<ClienteDaLista[]>>
  comprasDoCliente: (id: string) => Promise<Resultado<CompraCliente[]>>
  pendenciasDoCliente: (id: string) => Promise<Resultado<PendenciaCliente[]>>
  /** O que repor, pela media de venda de seis meses — achado do QA. */
  reposicao: () => Promise<Resultado<SugestaoDeReposicao[]>>
}

/** Uma linha da sugestao de reposicao (`GET /estoque/reposicao`). */
export type SugestaoDeReposicao = {
  productId: string
  description: string
  unitOfMeasure: string
  stock: number
  minStock: number
  monthlyAverage: number
  suggestedQuantity: number
  reason: 'vendas' | 'minimo' | 'negativo'
}

/** As consultas de verdade, pelo BFF. */
export const FONTES_REAIS: FontesDoAssistente = {
  historico: async (de, ate, porPagina) => {
    const r = await carregarHistorico({ termo: '', de, ate, pagina: 1, porPagina })
    return r.ok ? r : { ok: false, erro: r.error }
  },
  faturamento: carregarFaturamento,
  rankingDeClientes: carregarRankingDeClientes,
  rankingDeProdutos: carregarRankingDeProdutos,
  catalogo: async (estoque) => {
    const r = await carregarCatalogo({ termo: '', estoque, pagina: 1, porPagina: 100 })
    return r.ok ? { ok: true, dados: r.dados.produtos } : r
  },
  contasAPagar: async () => {
    const r = await carregarContasAPagar()
    return r.ok ? { ok: true, dados: r.dados.grupos.flatMap((g) => g.payables) } : r
  },
  contasAReceber: async () => {
    const r = await carregarContasAReceber()
    return r.ok ? { ok: true, dados: r.dados.grupos.flatMap((g) => g.receivables) } : r
  },
  dre: carregarDre,
  plano: async () => {
    const r = await carregarPlano()
    return r.ok ? { ok: true, dados: r.dados.accounts } : r
  },
  clientes: async (opcoes) => {
    const r = await listarClientes(opcoes)
    return r.ok ? { ok: true, dados: r.dados.clientes } : r
  },
  comprasDoCliente,
  pendenciasDoCliente,
  reposicao: async () => {
    const r = await pedir<{ items: SugestaoDeReposicao[] }>('/api/estoque/reposicao')
    return r.ok ? { ok: true, dados: r.dados.items } : r
  },
}

/* -------------------------------------------------------------------------- */
/* Reconhecimento da pergunta                                                 */
/* -------------------------------------------------------------------------- */

/** Remove acento e caixa para comparar sem depender de digitacao exata. */
function normalizar(texto: string): string {
  return texto.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
}

/**
 * O nome que vem depois de "cliente" — "o que o cliente Joao esta devendo".
 *
 * O "X" literal dos chips ("O cliente X esta cadastrado") nao e nome: sem um
 * nome de verdade, a resposta pergunta qual cliente.
 */
function nomeCitado(texto: string): string | null {
  /* Fim de palavra por espaco/pontuacao, e nao `\b`: o `\b` do JavaScript nao
     reconhece letra acentuada como letra, e "está" nunca fechava o nome —
     "Ana Souza está" ia para a busca (achado na rodada de uso). A busca do
     banco ignora acento e casa palavra por palavra. */
  const FIM = String.raw`(?=\s|[?!.,]|$)`
  const padroes = [
    /* "o cliente Joao esta devendo", "cliente Maria é ..." */
    new RegExp(
      String.raw`cliente\s+(?:chamad[oa]\s+)?(.+?)(?:\s+(?:esta|está|é|e|deve|devendo|comprou|foi|tem)${FIM}|[?!.]|$)`,
      'i',
    ),
    /* Achado do QA: "O Joao está cadastrado?", "Maria Souza é cliente?" — sem
       a palavra "cliente" antes do nome a pergunta caia em "qual cliente?". */
    new RegExp(
      String.raw`^\s*(?:(?:o|a)\s+)?(.+?)\s+(?:esta|está|é|e)\s+(?:cadastrad[oa]|cliente)`,
      'i',
    ),
    /* "tem o Joao cadastrado?", "existe cliente chamado Joao?" */
    new RegExp(
      String.raw`(?:tem|existe|há|ha)\s+(?:(?:o|a|um|uma)\s+)?(?:cliente\s+)?(?:chamad[oa]\s+)?(.+?)(?:\s+cadastrad[oa])?\s*[?!.]*$`,
      'i',
    ),
    /* "procure o Joao", "buscar cliente Maria" */
    new RegExp(
      String.raw`(?:procur[ea]r?|busc[ae]r?|ach[ea]r?)\s+(?:(?:o|a)\s+)?(?:cliente\s+)?(.+?)\s*[?!.]*$`,
      'i',
    ),
  ]
  for (const p of padroes) {
    const nome = (p.exec(texto)?.[1] ?? '').trim().replace(/[?!.,]+$/, '')
    if (nome.length < 2 || /^x$/i.test(nome)) continue
    if (/^(dizendo|para|que|algum|alguem|alguém|cliente|clientes)\b/i.test(nome)) continue
    return nome
  }
  return null
}

/* -------------------------------------------------------------------------- */
/* Formatacao                                                                 */
/* -------------------------------------------------------------------------- */

/** A api devolve CENTAVOS; `formatMoney` recebe reais. */
const centavos = (valor: number): string => formatMoney(valor / 100)

const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']

/** `2026-10` → `out/2026`. */
const rotuloDoMes = (aaaamm: string): string => {
  const [ano, mes] = aaaamm.split('-')
  return `${MESES[Number(mes) - 1] ?? mes}/${ano}`
}

const somarDias = (dia: string, n: number): string => {
  const d = new Date(`${dia}T12:00:00`)
  d.setDate(d.getDate() + n)
  return diaLocal(d)
}

/** `2026-10-02` → `02/10/2026`; o que ja vier formatado passa intacto. */
const diaBr = (dia: string): string =>
  /^\d{4}-\d{2}-\d{2}/.test(dia) ? dia.slice(0, 10).split('-').reverse().join('/') : dia

const inicioDoMes = (dia: string): string => `${dia.slice(0, 8)}01`

const fimDoMes = (dia: string): string => {
  const d = new Date(`${inicioDoMes(dia)}T12:00:00`)
  d.setMonth(d.getMonth() + 1)
  d.setDate(0)
  return diaLocal(d)
}

/** Primeiro dia do mes, `n` meses antes do mes de `dia`. */
const mesesAntes = (dia: string, n: number): string => {
  const d = new Date(`${inicioDoMes(dia)}T12:00:00`)
  d.setMonth(d.getMonth() - n)
  return diaLocal(d)
}

/** Proxima sexta-feira, ou hoje se hoje ja e sexta. */
const proximaSexta = (dia: string): string => {
  const d = new Date(`${dia}T12:00:00`)
  return somarDias(dia, (5 - d.getDay() + 7) % 7)
}

const emAberto = <T extends { amountCents: number; settledAmountCents: number; status: string }>(
  t: T,
): boolean => t.status !== 'settled' && t.status !== 'cancelled'

const saldoDe = (t: { amountCents: number; settledAmountCents: number }): number =>
  t.amountCents - t.settledAmountCents

/*
 * "Esta cadastrado" presumia o genero ("A cliente Marta esta cadastrado?") e
 * "compra(s)" soava de formulario — achado do teste ponta a ponta. A lista do
 * cliente vem com no maximo 20 vendas (`comprasDoCliente`): de 20 em diante,
 * o numero exato nao e conhecido aqui, e a frase nao inventa.
 */
export function resumoDasCompras(n: number): string {
  if (n === 0) return 'ainda sem compras'
  if (n === 1) return 'com 1 compra'
  return n >= 20 ? 'com 20 compras ou mais' : `com ${n} compras`
}

const NAO_CONSEGUI = 'Não consegui consultar os dados agora. Tente de novo em instantes.'

const abrir = (pergunta: string, rota: string): BlocoResposta => ({
  tipo: 'confirmacao',
  pergunta,
  acao: rota,
})

/* -------------------------------------------------------------------------- */
/* Respostas                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Responde a pergunta com as fontes dadas.
 *
 * `hoje` entra como parametro (AAAA-MM-DD, no fuso de quem pergunta) pelo
 * mesmo motivo de `ctx.now` no backend: o teste precisa fixar o dia.
 */
export async function responder(
  texto: string,
  contexto: Contexto,
  fontes: FontesDoAssistente,
  hoje: string,
): Promise<Resposta> {
  const t = normalizar(texto)
  const ctx: Contexto = { ...contexto }
  const r = (intencao: string, textoResposta: string, blocos: BlocoResposta[] = []): Resposta => ({
    intencao,
    texto: textoResposta,
    contexto: ctx,
    blocos,
  })

  /* ---------------- acoes que o assistente ainda nao executa ---------------- */

  if (t.includes('whatsapp') || t.includes('envie aviso') || t.includes('gerar link')) {
    return r(
      'acao_mensagem',
      'Mandar mensagem ao cliente pelo assistente ainda não está ligado. Por enquanto, o contato sai da ficha do cliente.',
      [abrir('Abrir a lista de clientes?', '/app/clientes')],
    )
  }
  if (t.startsWith('baixe') || t.includes('baixar')) {
    const receber = t.includes('receber') || !t.includes('pagar')
    return r(
      'acao_baixa',
      'A baixa de títulos ainda é feita pela tela de contas — lá você confere valor e data antes de confirmar.',
      [
        abrir(
          receber ? 'Abrir contas a receber?' : 'Abrir contas a pagar?',
          receber ? '/app/financeiro/contas-a-receber' : '/app/financeiro/contas-a-pagar',
        ),
      ],
    )
  }
  if (t.includes('pendencia') || t.includes('lancar um contato') || t.includes('lancar contato')) {
    return r('acao_crm', 'Pendências e contatos ficam no quadro do CRM.', [
      abrir('Abrir o CRM?', '/app/crm'),
    ])
  }
  if (t.includes('gerar contas a pagar')) {
    return r(
      'acao_custos_fixos',
      'As contas do mês saem dos custos fixos, em Plano de contas — o botão "Gerar contas do mês".',
      [abrir('Abrir o plano de contas?', '/app/financeiro/plano-de-contas')],
    )
  }
  /* Pedido de CADASTRAR ("cadastrar cliente", "quero cadastrar"), e nao a
     pergunta "o Fulano esta cadastrado?" — que tambem contem "cadastr" e caia
     aqui (achado do QA). */
  if (/cadastr(ar|e|o)\b|novo cadastro/.test(t) && !/cadastrad[oa]/.test(t)) {
    return r(
      'cadastrar_cliente',
      'O cadastro abre no formulário completo, com busca de CPF e CEP.',
      [
        {
          tipo: 'confirmacao',
          pergunta: 'Abrir o cadastro de cliente?',
          acao: 'abrir_cadastro_cliente',
        },
      ],
    )
  }

  /* ---------------- vendas ---------------- */

  if (t.includes('estornad') || t.includes('cancelad') || t.includes('devolvid')) {
    const h = await fontes.historico(somarDias(hoje, -30), hoje, 100)
    if (!h.ok) return r('vendas_estornadas', NAO_CONSEGUI)
    const desfeitas = h.dados.vendas.filter(
      (v) => v.status === 'cancelled' || v.status === 'returned' || v.devolvidoValor > 0,
    )
    return r(
      'vendas_estornadas',
      desfeitas.length === 0
        ? 'Nenhuma venda cancelada ou devolvida nos últimos 30 dias.'
        : `${quantos(desfeitas.length, 'venda cancelada', 'vendas canceladas')} ou com devolução nos últimos 30 dias:`,
      desfeitas.length === 0
        ? []
        : [
            {
              tipo: 'tabela',
              titulo: 'Canceladas e devolvidas',
              colunas: ['Venda', 'Cliente', 'Situação', 'Valor'],
              linhas: desfeitas.map((v) => [
                `#${v.numero}`,
                v.clienteNome ?? 'Balcão',
                v.status === 'cancelled'
                  ? 'Cancelada'
                  : `Devolvido ${formatMoney(v.devolvidoValor)}`,
                formatMoney(v.total),
              ]),
            },
          ],
    )
  }

  if (t.includes('ticket')) {
    const de = somarDias(hoje, -6)
    const h = await fontes.historico(de, hoje, 1)
    if (!h.ok) return r('ticket_medio', NAO_CONSEGUI)
    const { ticketMedio, quantidade, faturamento } = h.dados.resumo
    return r(
      'ticket_medio',
      ticketMedio === null
        ? 'Nenhuma venda nos últimos 7 dias, então não há ticket médio.'
        : `Ticket médio dos últimos 7 dias: ${formatMoney(ticketMedio)} (bruto, antes do desconto).`,
      ticketMedio === null
        ? []
        : [
            {
              tipo: 'indicador',
              rotulo: 'Ticket médio bruto (7 dias)',
              valor: formatMoney(ticketMedio),
              apoio: `${quantos(quantidade, 'venda')} · ${formatMoney(faturamento)}`,
            },
          ],
    )
  }

  if (t.includes('mes a mes') && t.includes('faturamento')) {
    const f = await fontes.faturamento(mesesAntes(hoje, 5), fimDoMes(hoje))
    if (!f.ok) return r('faturamento_mensal', NAO_CONSEGUI)
    return r('faturamento_mensal', 'Faturamento dos últimos 6 meses:', [
      {
        tipo: 'tabela',
        titulo: 'Faturamento mês a mês',
        colunas: ['Mês', 'Bruto', 'Líquido', 'Vendas'],
        linhas: f.dados.months.map((m) => [
          rotuloDoMes(m.month),
          centavos(m.grossCents),
          centavos(m.netCents),
          String(m.salesCount),
        ]),
      },
    ])
  }

  if (t.includes('quanto vendi') || t.includes('faturamento')) {
    const [h, f] = await Promise.all([
      fontes.historico(hoje, hoje, 1),
      fontes.faturamento(mesesAntes(hoje, 2), fimDoMes(hoje)),
    ])
    if (!h.ok) return r('faturamento', NAO_CONSEGUI)
    const { faturamento, liquido, quantidade, descontos, tarifas, impostos } = h.dados.resumo
    /* Achado do QA: o "liquido" daqui ja tinha tirado taxa de cartao e imposto,
       mas a frase nao dizia quanto de cada um — e no DRE combinado "venda
       liquida" e o bruto menos os descontos (taxa e imposto sao custos
       variaveis). Agora cada parcela aparece, na ordem do DRE. */
    const vendaLiquida = Math.round((faturamento - descontos) * 100) / 100
    return r(
      'faturamento',
      `Hoje você vendeu ${formatMoney(faturamento)} em ${quantos(quantidade, 'venda')}. ` +
        `Com ${formatMoney(descontos)} de desconto, a venda líquida foi ${formatMoney(vendaLiquida)}. ` +
        `Depois de ${formatMoney(tarifas)} de taxa de cartão e ${formatMoney(impostos)} de imposto das notas emitidas, ficam ${formatMoney(liquido)}.`,
      [
        {
          tipo: 'indicador',
          rotulo: 'Venda bruta hoje',
          valor: formatMoney(faturamento),
          apoio: quantos(quantidade, 'venda'),
        },
        {
          tipo: 'indicador',
          rotulo: 'Venda líquida hoje',
          valor: formatMoney(vendaLiquida),
          apoio: `bruto menos ${formatMoney(descontos)} de desconto`,
        },
        {
          tipo: 'indicador',
          rotulo: 'Fica para a loja',
          valor: formatMoney(liquido),
          apoio: `depois de ${formatMoney(tarifas)} de taxa de cartão e ${formatMoney(impostos)} de imposto das notas`,
        },
        ...(f.ok
          ? [
              {
                tipo: 'tabela' as const,
                titulo: 'Últimos meses',
                colunas: ['Mês', 'Bruto', 'Fica para a loja', 'Vendas'],
                linhas: [...f.dados.months]
                  .reverse()
                  .map((m) => [
                    rotuloDoMes(m.month),
                    centavos(m.grossCents),
                    centavos(m.netCents),
                    String(m.salesCount),
                  ]),
              },
            ]
          : []),
      ],
    )
  }

  /* ---------------- plano de contas e DRE ---------------- */

  if (t.includes('dre')) {
    const d = await fontes.dre(inicioDoMes(hoje), fimDoMes(hoje))
    if (!d.ok) return r('dre', NAO_CONSEGUI)
    const x = d.dados
    return r(
      'dre',
      `DRE de ${rotuloDoMes(hoje.slice(0, 7))}: resultado operacional de ${centavos(x.operatingResultCents)}.`,
      [
        {
          tipo: 'lista',
          titulo: `DRE ${rotuloDoMes(hoje.slice(0, 7))}`,
          itens: [
            /* O formato da margem de contribuicao, como a tela do DRE (NR-204). */
            { rotulo: 'Vendas brutas', valor: centavos(x.grossRevenueCents) },
            { rotulo: 'Descontos', valor: centavos(-x.discountsCents) },
            { rotulo: 'Venda líquida', valor: centavos(x.netSalesCents) },
            { rotulo: 'Custos variáveis', valor: centavos(-x.variableCostsCents) },
            { rotulo: 'Margem de contribuição', valor: centavos(x.contributionMarginCents) },
            { rotulo: 'Despesas', valor: centavos(-x.operatingExpensesCents) },
            {
              rotulo: 'Resultado operacional',
              valor: centavos(x.operatingResultCents),
              destaque: true,
            },
          ],
        },
        abrir('Abrir o DRE completo?', '/app/financeiro/dre'),
      ],
    )
  }

  if (t.includes('gastos') && t.includes('mes a mes')) {
    const meses = [2, 1, 0].map((n) => mesesAntes(hoje, n))
    const dres = await Promise.all(meses.map((m) => fontes.dre(m, fimDoMes(m))))
    if (dres.some((d) => !d.ok)) return r('gastos_mensais', NAO_CONSEGUI)
    return r('gastos_mensais', 'Despesas e custos dos últimos 3 meses:', [
      {
        tipo: 'tabela',
        titulo: 'Gastos mês a mês',
        colunas: ['Mês', 'Custos', 'Despesas', 'Total'],
        linhas: dres.map((d, i) => {
          const x = (d as { ok: true; dados: Dre }).dados
          return [
            rotuloDoMes(meses[i]!.slice(0, 7)),
            centavos(x.costCents),
            centavos(x.expensesCents),
            centavos(x.costCents + x.expensesCents),
          ]
        }),
      },
    ])
  }

  if (t.includes('plano de conta') || t.includes('planos de conta')) {
    /* "Resuma o total a pagar por plano de conta": o que esta EM ABERTO. */
    if (t.includes('pagar')) {
      const [p, plano] = await Promise.all([fontes.contasAPagar(), fontes.plano()])
      if (!p.ok || !plano.ok) return r('pagar_por_plano', NAO_CONSEGUI)
      const nomes = new Map(plano.dados.map((c) => [c.id, c.name]))
      const porConta = new Map<string, number>()
      for (const c of p.dados.filter(emAberto)) {
        const nome =
          c.accountId === null
            ? 'Sem classificação'
            : (nomes.get(c.accountId) ?? 'Sem classificação')
        porConta.set(nome, (porConta.get(nome) ?? 0) + saldoDe(c))
      }
      const linhas = [...porConta.entries()].sort((a, b) => b[1] - a[1])
      return r(
        'pagar_por_plano',
        linhas.length === 0
          ? 'Não há contas a pagar em aberto.'
          : 'Total a pagar em aberto, por plano de conta:',
        linhas.length === 0
          ? []
          : [
              {
                tipo: 'tabela',
                titulo: 'A pagar por plano de conta',
                colunas: ['Plano de conta', 'Em aberto'],
                linhas: linhas.map(([nome, v]) => [nome, centavos(v)]),
              },
            ],
      )
    }

    const d = await fontes.dre(inicioDoMes(hoje), fimDoMes(hoje))
    if (!d.ok) return r('ranking_planos', NAO_CONSEGUI)
    /* "Gastos do plano de conta Fornecedores": filtra pelo nome citado. */
    const citado = /plano de conta\s+(.+)$/i.exec(texto)?.[1]?.trim()
    const gastos = d.dados.lines
      .filter((l) => l.type === 'expense' || l.type === 'cost')
      .filter((l) => !citado || normalizar(l.accountName).includes(normalizar(citado)))
      .sort((a, b) => b.amountCents - a.amountCents)
    return r(
      'ranking_planos',
      gastos.length === 0
        ? citado
          ? `Nenhum gasto no plano "${citado}" em ${rotuloDoMes(hoje.slice(0, 7))}.`
          : `Nenhum gasto lançado em ${rotuloDoMes(hoje.slice(0, 7))}.`
        : `Gastos de ${rotuloDoMes(hoje.slice(0, 7))} por plano de conta:`,
      gastos.length === 0
        ? []
        : [
            {
              tipo: 'tabela',
              titulo: 'Gastos por plano de conta',
              colunas: ['Plano de conta', 'Lançamentos', 'Total'],
              linhas: gastos.map((l) => [
                l.accountName,
                String(l.entryCount),
                centavos(l.amountCents),
              ]),
            },
          ],
    )
  }

  /* ---------------- contas a receber ---------------- */

  if (t.includes('receber') || t.includes('vencido') || t === 'ranking por cliente') {
    const rec = await fontes.contasAReceber()
    if (!rec.ok) return r('contas_receber', NAO_CONSEGUI)
    const abertos = rec.dados.filter(emAberto)

    if (t.includes('ranking')) {
      const porCliente = new Map<string, number>()
      for (const x of abertos) {
        const nome = x.customerName ?? 'Sem cliente'
        porCliente.set(nome, (porCliente.get(nome) ?? 0) + saldoDe(x))
      }
      const linhas = [...porCliente.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10)
      return r('receber_por_cliente', 'Quem mais tem a pagar para a loja:', [
        {
          tipo: 'tabela',
          titulo: 'A receber por cliente',
          colunas: ['Cliente', 'Em aberto'],
          linhas: linhas.map(([nome, v]) => [nome, centavos(v)]),
        },
      ])
    }

    const vencidos = abertos.filter((x) => daysUntil(x.dueDate) < 0)
    const lista = t.includes('vencido') ? vencidos : abertos
    const total = lista.reduce((s, x) => s + saldoDe(x), 0)
    return r(
      'contas_receber',
      lista.length === 0
        ? t.includes('vencido')
          ? 'Nada vencido a receber.'
          : 'Não há nada a receber em aberto.'
        : `${quantos(lista.length, 'título')} ${t.includes('vencido') ? plural(lista.length, 'vencido') : 'em aberto'}, somando ${centavos(total)}.`,
      lista.length === 0
        ? []
        : [
            {
              tipo: 'lista',
              titulo: t.includes('vencido') ? 'Vencidos' : 'A receber',
              itens: [...lista]
                .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
                .slice(0, 10)
                .map((x) => ({
                  rotulo: `${x.customerName ?? 'Sem cliente'} · ${x.description}`,
                  valor: `${centavos(saldoDe(x))} · vence ${x.dueDate.split('-').reverse().join('/')}`,
                  destaque: daysUntil(x.dueDate) < 0,
                })),
            },
          ],
    )
  }

  /* ---------------- clientes ---------------- */

  if (t.includes('ranking') && t.includes('cliente')) {
    const de = somarDias(hoje, -89)
    const rk = await fontes.rankingDeClientes(de, hoje)
    if (!rk.ok) return r('ranking_clientes', NAO_CONSEGUI)
    const top = rk.dados.customers.slice(0, 5)
    return r(
      'ranking_clientes',
      top.length === 0
        ? 'Nenhuma venda para cliente identificado nos últimos 90 dias.'
        : 'Seus maiores clientes nos últimos 90 dias:',
      top.length === 0
        ? []
        : [
            {
              tipo: 'tabela',
              titulo: 'Ranking de clientes (90 dias)',
              colunas: ['Cliente', 'Compras', 'Total'],
              linhas: top.map((c) => [c.customerName, String(c.salesCount), centavos(c.netCents)]),
            },
          ],
    )
  }

  if (t.includes('nao compram') || t.includes('sumiram') || t.includes('inativ')) {
    const c = await fontes.clientes({ filtro: 'inativos' })
    if (!c.ok) return r('clientes_inativos', NAO_CONSEGUI)
    return r(
      'clientes_inativos',
      c.dados.length === 0
        ? 'Nenhum cliente sem comprar há mais de 60 dias.'
        : `${quantos(c.dados.length, 'cliente')} sem comprar há mais de 60 dias.`,
      c.dados.length === 0
        ? []
        : [
            {
              tipo: 'lista',
              titulo: 'Sem comprar há 60 dias',
              itens: c.dados.slice(0, 15).map((x) => ({
                rotulo: x.nome,
                valor:
                  x.ultimaCompra === null
                    ? 'nunca comprou'
                    : `há ${Math.abs(daysUntil(x.ultimaCompra))} dias`,
              })),
            },
          ],
    )
  }

  /* ---------------- produtos ---------------- */

  if ((t.includes('ranking') && t.includes('produto')) || t.includes('mais vendidos')) {
    const rk = await fontes.rankingDeProdutos(somarDias(hoje, -29), hoje)
    if (!rk.ok) return r('ranking_produtos', NAO_CONSEGUI)
    const top = rk.dados.products.slice(0, 5)
    return r(
      'ranking_produtos',
      top.length === 0
        ? 'Nenhum produto vendido nos últimos 30 dias.'
        : 'Mais vendidos nos últimos 30 dias:',
      top.length === 0
        ? []
        : [
            {
              tipo: 'tabela',
              titulo: 'Mais vendidos (30 dias)',
              colunas: ['Produto', 'Qtd', 'Faturamento'],
              linhas: top.map((p) => [p.productName, String(p.quantity), centavos(p.netCents)]),
            },
          ],
    )
  }

  if (t.includes('lucrativ')) {
    const c = await fontes.catalogo('todos')
    if (!c.ok) return r('produtos_lucrativos', NAO_CONSEGUI)
    const top = c.dados
      .filter((p) => p.precoVenda > 0)
      .map((p) => ({ p, margem: ((p.precoVenda - p.precoCusto) / p.precoVenda) * 100 }))
      .sort((a, b) => b.margem - a.margem)
      .slice(0, 5)
    return r('produtos_lucrativos', 'Os produtos com maior margem:', [
      {
        tipo: 'tabela',
        titulo: 'Maior margem',
        colunas: ['Produto', 'Custo', 'Venda', 'Margem'],
        linhas: top.map(({ p, margem }) => [
          p.descricao,
          formatMoney(p.precoCusto),
          formatMoney(p.precoVenda),
          `${margem.toFixed(1).replace('.', ',')}%`,
        ]),
      },
    ])
  }

  if (t.includes('sem venda') || t.includes('nao vende') || t.includes('parado')) {
    const [c, rk] = await Promise.all([
      fontes.catalogo('todos'),
      fontes.rankingDeProdutos(somarDias(hoje, -59), hoje),
    ])
    if (!c.ok || !rk.ok) return r('produtos_parados', NAO_CONSEGUI)
    const vendidos = new Set(rk.dados.products.map((p) => p.productId))
    const parados = c.dados.filter((p) => !vendidos.has(p.id) && p.estoque > 0)
    return r(
      'produtos_parados',
      parados.length === 0
        ? 'Todo produto com estoque vendeu nos últimos 60 dias.'
        : `${quantos(parados.length, 'produto')} com estoque e sem venda nos últimos 60 dias.`,
      parados.length === 0
        ? []
        : [
            {
              tipo: 'lista',
              titulo: 'Sem venda em 60 dias',
              itens: parados.slice(0, 15).map((p) => ({
                rotulo: p.descricao,
                valor: `${p.estoque} em estoque`,
              })),
            },
          ],
    )
  }

  if (t.includes('reposic') || t.includes('estoque') || t.includes('repor')) {
    /* Achado do QA: a pergunta so olhava o estoque minimo — produto sem minimo
       e produto negativo nunca apareciam. A regra agora e do servidor: o que
       vendeu nos ultimos seis meses / 6, menos o estoque (e o minimo e o
       negativo continuam valendo). */
    const c = await fontes.reposicao()
    if (!c.ok) return r('reposicao', NAO_CONSEGUI)
    return r(
      'reposicao',
      c.dados.length === 0
        ? 'Nenhum produto precisa de reposição: o estoque cobre a média de venda do mês.'
        : `${quantos(c.dados.length, 'produto')} para repor, pela média de venda dos últimos 6 meses.`,
      c.dados.length === 0
        ? []
        : [
            {
              tipo: 'tabela',
              titulo: 'Precisa repor',
              colunas: ['Produto', 'Estoque', 'Média/mês', 'Comprar'],
              linhas: c.dados.map((p) => [
                p.description,
                String(p.stock),
                p.monthlyAverage.toLocaleString('pt-BR'),
                `${p.suggestedQuantity} ${p.unitOfMeasure}` +
                  (p.reason === 'negativo'
                    ? ' (negativo)'
                    : p.reason === 'minimo'
                      ? ' (mínimo)'
                      : ''),
              ]),
            },
          ],
    )
  }

  /* ---------------- contas a pagar ---------------- */

  if (t.includes('pagar')) {
    const p = await fontes.contasAPagar()
    if (!p.ok) return r('contas_pagar', NAO_CONSEGUI)
    const abertas = p.dados.filter(emAberto)
    const vencidas = abertas.filter((c) => c.dueDate < hoje)
    const itens = (lista: ContaAPagar[], destaque = false) =>
      lista.map((c) => ({
        rotulo: `${c.supplier} · ${c.description}`,
        valor: `${centavos(saldoDe(c))} · ${c.dueDate.split('-').reverse().join('/')}`,
        destaque,
      }))

    if (t.includes('total')) {
      const total = abertas.reduce((s, c) => s + saldoDe(c), 0)
      const totalVencido = vencidas.reduce((s, c) => s + saldoDe(c), 0)
      return r('total_pagar', `Total a pagar em aberto: ${centavos(total)}.`, [
        {
          tipo: 'indicador',
          rotulo: 'Total a pagar',
          valor: centavos(total),
          apoio: `${quantos(abertas.length, 'conta')} · ${centavos(totalVencido)} vencido`,
        },
      ])
    }

    const ate = t.includes('sexta') ? proximaSexta(hoje) : hoje
    const noPeriodo = abertas.filter((c) => c.dueDate >= hoje && c.dueDate <= ate)
    const total = noPeriodo.reduce((s, c) => s + saldoDe(c), 0)
    const periodo = t.includes('sexta') ? 'até sexta' : 'hoje'
    return r(
      'contas_pagar',
      noPeriodo.length === 0
        ? `Nada vencendo ${periodo}.`
        : `${quantos(noPeriodo.length, 'conta')} vencendo ${periodo}, somando ${centavos(total)}.`,
      [
        ...(noPeriodo.length > 0
          ? [{ tipo: 'lista' as const, titulo: `Vence ${periodo}`, itens: itens(noPeriodo) }]
          : []),
        ...(vencidas.length > 0
          ? [{ tipo: 'lista' as const, titulo: 'Em atraso', itens: itens(vencidas, true) }]
          : []),
      ],
    )
  }

  /* ---------------- um cliente especifico ---------------- */

  const nome = nomeCitado(texto)
  const falaDeCliente =
    nome !== null ||
    t.includes('o que ele comprou') ||
    t.includes('o que ela comprou') ||
    t.includes('ultima compra') ||
    t.includes('devendo') ||
    t.includes('esta cadastrad') ||
    t.includes('e cliente')

  if (falaDeCliente) {
    if (nome !== null) {
      const achados = await fontes.clientes({ termo: nome })
      if (!achados.ok) return r('cliente', NAO_CONSEGUI)
      if (achados.dados.length === 0) {
        return r('cliente_nao_encontrado', `Não achei nenhum cliente com "${nome}".`, [
          { tipo: 'confirmacao', pergunta: 'Quer cadastrar?', acao: 'abrir_cadastro_cliente' },
        ])
      }
      /* Mais de um com o nome: escolher o primeiro em silencio respondia sobre
         o cliente errado. So segue direto quando o nome bate inteiro. */
      const exato = achados.dados.filter((c) => normalizar(c.nome) === normalizar(nome))
      const cliente = achados.dados.length === 1 ? achados.dados[0] : exato[0]
      if (cliente === undefined || exato.length > 1) {
        return r(
          'cliente_varios',
          t.includes('cadastrad') || t.includes('e cliente')
            ? `Sim, achei ${achados.dados.length} clientes com "${nome}". De qual você quer saber?`
            : `Achei ${achados.dados.length} clientes com "${nome}". De qual você está falando?`,
          [
            {
              tipo: 'lista',
              titulo: 'Clientes encontrados',
              itens: achados.dados.slice(0, 8).map((c) => ({ rotulo: c.nome, valor: '' })),
            },
            { tipo: 'texto', texto: 'Repita a pergunta com o nome completo.' },
          ],
        )
      }
      ctx.clienteId = cliente.id
      ctx.clienteNome = cliente.nome
    }

    if (ctx.clienteId === null) {
      return r('sem_contexto', 'De qual cliente você está falando? Diga o nome que eu busco.')
    }
    const nomeDoCliente = ctx.clienteNome ?? 'o cliente'

    if (t.includes('devendo') || t.includes('deve')) {
      const pend = await fontes.pendenciasDoCliente(ctx.clienteId)
      if (!pend.ok) return r('divida_cliente', NAO_CONSEGUI)
      const total = pend.dados.reduce((s, x) => s + x.valor, 0)
      return r(
        'divida_cliente',
        pend.dados.length === 0
          ? `${nomeDoCliente} não deve nada.`
          : `${nomeDoCliente} deve ${formatMoney(total)}.`,
        pend.dados.length === 0
          ? []
          : [
              {
                tipo: 'lista',
                titulo: `Em aberto de ${nomeDoCliente}`,
                itens: pend.dados.map((x) => ({
                  rotulo: x.referente,
                  valor: `${formatMoney(x.valor)} · vence ${diaBr(x.vencimento)}`,
                  destaque: x.status === 'vencido',
                })),
              },
            ],
      )
    }

    const compras = await fontes.comprasDoCliente(ctx.clienteId)
    if (!compras.ok) return r('compras_cliente', NAO_CONSEGUI)

    if (t.includes('cadastrad') || t.includes('e cliente')) {
      return r(
        'resumo_cliente',
        `Sim, encontrei ${nomeDoCliente} no cadastro, ${resumoDasCompras(compras.dados.length)}.`,
        [{ tipo: 'texto', texto: 'Pergunte, por exemplo: qual foi a última compra?' }],
      )
    }

    if (t.includes('ultima compra')) {
      const ultima = compras.dados[0]
      return r(
        'ultima_compra',
        ultima === undefined
          ? `${nomeDoCliente} ainda não comprou.`
          : `A última compra de ${nomeDoCliente} foi em ${diaBr(ultima.data)}, de ${formatMoney(ultima.valor)}.`,
      )
    }

    return r(
      'compras_cliente',
      compras.dados.length === 0
        ? `${nomeDoCliente} ainda não comprou.`
        : `As últimas compras de ${nomeDoCliente}:`,
      compras.dados.length === 0
        ? []
        : [
            {
              tipo: 'tabela',
              titulo: `Compras de ${nomeDoCliente}`,
              colunas: ['Venda', 'Data', 'Itens', 'Total'],
              linhas: compras.dados
                .slice(0, 10)
                .map((v) => [v.numero, diaBr(v.data), String(v.itens), formatMoney(v.valor)]),
            },
          ],
    )
  }

  /* --- Nao entendeu --- */
  return r(
    'desconhecida',
    'Ainda não sei responder isso. Tente uma das sugestões abaixo, ou pergunte sobre vendas, clientes, produtos ou contas.',
  )
}

/* -------------------------------------------------------------------------- */
/* Agente                                                                     */
/* -------------------------------------------------------------------------- */

/** Prefixo de acao que vira mensagem ao agente — ver `BlocoResposta`. */
export const ACAO_RESPONDER = 'responder:'

export const RESPOSTA_SIM = 'Sim, pode confirmar.'
export const RESPOSTA_NAO = 'Não, cancela.'

/** A `intencao` de um pedido que nao teve resposta do agente. */
export const FALHA_DO_AGENTE = 'agente:falha'

/** O que `POST /agent/messages` devolve — `AgentReply` em `@na-regua/contracts`. */
type RespostaDoAgente = {
  kind: 'answer' | 'clarify' | 'unknown' | 'confirmation' | 'ignored'
  text: string
  confirmationId?: string
}

/**
 * Como o pedido ao agente terminou.
 *
 * `indisponivel` e so quando a PROPRIA api diz que a instalacao nao tem modelo:
 * ai a tela cai no caminho por palavra-chave. Qualquer outra falha e mostrada como
 * falha — responder com outro "cerebro" depois de um erro faria a mesma pergunta
 * ter duas respostas diferentes conforme o humor da rede.
 *
 * `falhou` e a recusa da api: nada aconteceu. `sem_resposta` e nao saber: o servidor
 * continua o turno depois que a tela desiste, e pode gravar — TRI-056.
 */
export type TurnoDoAgente =
  | { status: 'respondeu'; resposta: RespostaDoAgente }
  | { status: 'indisponivel' }
  | { status: 'falhou'; erro: string }
  | { status: 'sem_resposta'; motivo: string }

/** O codigo da api sem modelo. O status nao basta: proxy e prazo tambem dao 503. */
const SEM_MODELO = 'AGENT_NOT_CONFIGURED'

const RESPOSTA_PERDIDA = 'A resposta do assistente demorou ou se perdeu no caminho.'

/**
 * A proposta a que a mensagem se refere: a do botao tocado ou, no texto digitado, a
 * que a tela mostra (`null` = nenhuma). O servidor nao sabe se a proposta chegou aqui,
 * e sem isso um "pode" gravaria a que se perdeu no caminho — TRI-093.
 */
export type PropostaDaMensagem =
  { confirmationId: string | undefined } | { visibleConfirmationId: string | null }

export type EnviarAoAgente = (texto: string, proposta: PropostaDaMensagem) => Promise<TurnoDoAgente>

export const ENVIAR_AO_AGENTE: EnviarAoAgente = async (texto, proposta) => {
  let resposta: Response
  try {
    resposta = await bffFetch('/api/assistente/mensagens', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ text: texto, ...proposta }),
    })
  } catch {
    return { status: 'sem_resposta', motivo: 'Sem conexão. Verifique sua internet.' }
  }

  const corpo = (await resposta.json().catch(() => ({}))) as {
    error?: { code?: string; message?: string; fields?: { message?: string }[] }
  } & Partial<RespostaDoAgente>

  if (resposta.status === 503 && corpo.error?.code === SEM_MODELO) return { status: 'indisponivel' }
  if (resposta.status >= 500) return { status: 'sem_resposta', motivo: RESPOSTA_PERDIDA }

  if (!resposta.ok) {
    const doCampo = corpo.error?.fields?.find((f) => f.message)?.message
    return {
      status: 'falhou',
      erro: doCampo ?? corpo.error?.message ?? 'Não consegui falar com o assistente agora.',
    }
  }

  if (typeof corpo.kind !== 'string' || typeof corpo.text !== 'string') {
    return { status: 'sem_resposta', motivo: RESPOSTA_PERDIDA }
  }

  return {
    status: 'respondeu',
    resposta: {
      kind: corpo.kind,
      text: corpo.text,
      ...(corpo.confirmationId === undefined ? {} : { confirmationId: corpo.confirmationId }),
    },
  }
}

const ehProposta = (bloco: BlocoResposta): boolean =>
  bloco.tipo === 'confirmacao' && bloco.acao.startsWith(ACAO_RESPONDER)

/**
 * Os blocos que ainda valem — TRI-032.
 *
 * So a ultima proposta tem botoes, e so ate o toque: o "Sim" de uma antiga
 * parecia aceitar o que estava escrito nela, e gravava a nova.
 */
export function blocosVisiveis(
  mensagem: Mensagem,
  mensagens: readonly Mensagem[],
  propostaRespondida: string | null,
): BlocoResposta[] {
  const blocos = mensagem.blocos ?? []
  if (mensagem.id === mensagemComProposta(mensagens, propostaRespondida)?.id) return blocos
  return blocos.filter((bloco) => !ehProposta(bloco))
}

function mensagemComProposta(
  mensagens: readonly Mensagem[],
  propostaRespondida: string | null,
): Mensagem | undefined {
  const ultima = mensagens.filter((m) => m.blocos?.some(ehProposta)).at(-1)
  return ultima?.id === propostaRespondida ? undefined : ultima
}

/** A proposta com botoes na tela agora; `null` = nenhuma, como ao recarregar. */
export function propostaNaTela(
  mensagens: readonly Mensagem[],
  propostaRespondida: string | null,
): string | null {
  const blocos = mensagemComProposta(mensagens, propostaRespondida)?.blocos ?? []
  for (const bloco of blocos) {
    if (bloco.tipo === 'confirmacao' && ehProposta(bloco)) return bloco.confirmationId ?? null
  }
  return null
}

/** A resposta do agente no formato da tela. */
export function respostaDoAgente(r: RespostaDoAgente, contexto: Contexto): Resposta {
  if (r.kind === 'confirmation') {
    return {
      texto: r.text,
      blocos: [
        {
          tipo: 'confirmacao',
          pergunta: 'Confirma?',
          acao: `${ACAO_RESPONDER}${RESPOSTA_SIM}`,
          acaoRecusar: `${ACAO_RESPONDER}${RESPOSTA_NAO}`,
          ...(r.confirmationId === undefined ? {} : { confirmationId: r.confirmationId }),
        },
      ],
      contexto,
      intencao: 'agente:confirmacao',
    }
  }

  /* `ignored` so acontece quando a api nao achou quem fala — com sessao,
     nao devia. Balao vazio seria pior que dizer o que houve. */
  const texto =
    r.kind === 'ignored' || r.text.trim() === ''
      ? 'Não consegui responder agora. Tenta de novo em instantes?'
      : r.text

  return { texto, blocos: [], contexto, intencao: `agente:${r.kind}` }
}

/**
 * Pergunta ao agente; sem modelo na instalacao, responde por palavra-chave.
 *
 * Devolve a resposta com o contexto atualizado. O contexto so muda no
 * caminho por palavra-chave: o do agente fica no servidor.
 */
export async function enviarMensagem(
  { texto, propostaNaTela }: { texto: string; propostaNaTela: string | null },
  contexto: Contexto,
  agente: EnviarAoAgente = ENVIAR_AO_AGENTE,
  fontes: FontesDoAssistente = FONTES_REAIS,
): Promise<Resposta> {
  const enviarComTela = (t: string) => agente(t, { visibleConfirmationId: propostaNaTela })
  return conversar(texto, contexto, enviarComTela, fontes, REPITA_A_MENSAGEM)
}

/**
 * Repetir a MESMA mensagem e seguro: o pedido vira outra proposta, que fecha a
 * anterior, e o aceite repetido responde o que ja foi gravado. Pedir de novo depois
 * de um aceite e que vende duas vezes.
 */
const REPITA_A_MENSAGEM =
  'Não sei se a sua mensagem chegou. Mande a mesma mensagem de novo, sem mudar nada: ' +
  'pedido só é gravado com a sua confirmação, e confirmação repetida não grava duas vezes.'

const REPITA_O_TOQUE =
  'Não sei se a sua resposta chegou. Toque de novo na proposta, que ela não grava duas vezes.'

async function conversar(
  texto: string,
  contexto: Contexto,
  enviar: (texto: string) => Promise<TurnoDoAgente>,
  fontes: FontesDoAssistente,
  comoRepetir: string,
): Promise<Resposta> {
  const turno = await enviar(texto)

  if (turno.status === 'respondeu') return respostaDoAgente(turno.resposta, contexto)

  if (turno.status === 'falhou') {
    return { texto: turno.erro, blocos: [], contexto, intencao: FALHA_DO_AGENTE }
  }

  if (turno.status === 'sem_resposta') {
    const aviso = `${turno.motivo} ${comoRepetir}`
    return { texto: aviso, blocos: [], contexto, intencao: FALHA_DO_AGENTE }
  }

  return responder(texto, contexto, fontes, diaLocal(new Date()))
}

/**
 * O toque no botao de uma proposta — NR-427.
 *
 * Sem resposta, a gravacao pode ter acontecido. Repetir o toque e seguro, porque
 * ele diz a proposta; repetir o pedido criaria outra.
 */
export async function responderProposta(
  resposta: { texto: string; confirmationId?: string | undefined },
  contexto: Contexto,
  agente: EnviarAoAgente = ENVIAR_AO_AGENTE,
  fontes: FontesDoAssistente = FONTES_REAIS,
): Promise<Resposta> {
  const enviarComProposta = (texto: string) =>
    agente(texto, { confirmationId: resposta.confirmationId })
  return conversar(resposta.texto, contexto, enviarComProposta, fontes, REPITA_O_TOQUE)
}
