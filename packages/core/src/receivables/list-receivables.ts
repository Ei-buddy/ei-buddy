import { PREFIXO_RECEBIVEL_DE_CARTAO } from '@na-regua/contracts'
import type { ReceivableOutput } from '@na-regua/contracts'
import { type FaixaDeVencimento, faixaDeVencimento } from '@na-regua/domain'
import type { ExecutionContext } from '../context.js'
import type { ReceivableQueries } from '../ports/receivable-repository.js'
import { QUITADAS_NA_LISTA } from '../payables/list-payables.js'
import { hojeDaLoja } from '../dia-no-fuso.js'

export type ListReceivablesDeps = { readonly receivables: ReceivableQueries }

export type GrupoDeRecebimento = {
  readonly faixa: FaixaDeVencimento
  readonly receivables: readonly ReceivableOutput[]
  /** Quantos titulos o grupo tem, mesmo quando so os primeiros vem em `receivables`. */
  readonly count: number
  /** Soma do que AINDA falta receber, nao do valor original. */
  readonly totalCents: number
}

export type ReceivablesAgrupadas = {
  readonly grupos: readonly GrupoDeRecebimento[]
  /** Total em aberto, somando todos os grupos. */
  readonly totalCents: number
  /**
   * Ha recebivel vencido — o que exige acao hoje.
   *
   * Campo proprio, como em `listPayables`, e nao "procure o grupo overdue e
   * veja se tem item": a tela de abertura pergunta uma coisa so, e obriga-la a
   * percorrer a estrutura convida cada tela a responder de um jeito.
   */
  readonly temVencidas: boolean
  /**
   * Os quitados mais recentes, do mais novo para o mais antigo — o filtro
   * "Recebidos" da tela. Fora dos grupos e do total, como em `listPayables`.
   */
  readonly quitadas: readonly ReceivableOutput[]
}

/** A ordem em que o lojista quer ver, e nao a alfabetica. */
const ORDEM: readonly FaixaDeVencimento[] = ['overdue', 'today', 'week', 'month', 'later']

/**
 * Contas a receber agrupadas por vencimento — RF-064, RF-066.
 *
 * Mesma forma de `listPayables`, e de proposito: as duas telas sao a mesma
 * estrutura com a contraparte trocada, e formas diferentes fariam o total
 * significar uma coisa numa e outra na outra.
 *
 * Leitura: nao passa por `assertCanWrite`. `accountant` e somente leitura, e e
 * quem mais consulta esta lista.
 *
 * So o que esta em aberto. Recebivel ja recebido nao pertence a "o que entra
 * esta semana", e cancelado nao pertence a lugar nenhum.
 */
export async function listReceivables(
  deps: ListReceivablesDeps,
  ctx: ExecutionContext,
  filtro: {
    /** So os do cliente — a ficha do cliente mostra as pendencias dele (RF-072). */
    readonly customerId?: string
    /** So os primeiros de cada grupo, e nenhum quitado — como em `listPayables`. */
    readonly porGrupo?: number
  } = {},
): Promise<ReceivablesAgrupadas> {
  const doCliente = filtro.customerId === undefined ? {} : { customerId: filtro.customerId }
  const [lidos, quitadas] = await Promise.all([
    deps.receivables.list(ctx.companyId, { status: ['open', 'partially_settled'], ...doCliente }),
    filtro.porGrupo === undefined
      ? deps.receivables.list(ctx.companyId, {
          status: ['settled'],
          ...doCliente,
          maisRecentes: QUITADAS_NA_LISTA,
        })
      : [],
  ])

  /* Na visao do CLIENTE, parcela de cartao nao e divida dele: quem paga e a
     operadora. Na lista geral da loja ela continua, porque e dinheiro a entrar. */
  const abertos =
    filtro.customerId === undefined
      ? lidos
      : lidos.filter((r) => !r.description.startsWith(PREFIXO_RECEBIVEL_DE_CARTAO))

  const hoje = hojeDaLoja(ctx.now)

  const porFaixa = new Map<FaixaDeVencimento, ReceivableOutput[]>(ORDEM.map((f) => [f, []]))
  for (const r of abertos) {
    porFaixa.get(faixaDeVencimento(r.dueDate, hoje))!.push(r)
  }

  const grupos = ORDEM.map((faixa) => {
    const receivables = porFaixa
      .get(faixa)!
      /* Dentro do grupo, o que vence antes vem antes. */
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
    return {
      faixa,
      receivables: receivables.slice(0, filtro.porGrupo),
      count: receivables.length,
      totalCents: somarEmAberto(receivables),
    }
  })

  return {
    grupos,
    totalCents: grupos.reduce((soma, g) => soma + g.totalCents, 0),
    temVencidas: grupos.find((g) => g.faixa === 'overdue')!.count > 0,
    quitadas:
      filtro.customerId === undefined
        ? quitadas
        : quitadas.filter((r) => !r.description.startsWith(PREFIXO_RECEBIVEL_DE_CARTAO)),
  }
}

/**
 * O que falta receber, e sobre o BRUTO.
 *
 * `amountCents` e nao `netAmountCents`: a baixa abate do valor devido pelo
 * cliente, e e esse que ele paga. O liquido e o que sobra depois da tarifa da
 * adquirente, e serve para prever caixa — usa-lo aqui faria a conta de mil
 * reais parecer quitada com novecentos e setenta recebidos.
 */
function somarEmAberto(receivables: readonly ReceivableOutput[]): number {
  return receivables.reduce((soma, r) => soma + (r.amountCents - r.settledAmountCents), 0)
}
