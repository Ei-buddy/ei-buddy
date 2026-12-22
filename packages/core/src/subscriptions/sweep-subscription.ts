import { motivoDoErro, type SubscriptionNotice, type SubscriptionStatus } from '@na-regua/contracts'
import type { ExecutionContext } from '../context.js'
import type { SubscriptionProvider } from '../ports/subscription-provider.js'
import type { SubscriptionRepository } from '../ports/subscription-repository.js'
import { avisarLojista, type AvisarLojistaDeps, type DesfechoDoAviso } from './avisar-lojista.js'
import { avisoDoDia } from './aviso-do-dia.js'
import { concluirCancelamento } from './cancelar.js'
import { conciliarComProvedor } from './conciliar.js'
import { avancar, paraDecidir, type PoliticaDeAssinatura } from './estado.js'
import { hojeDaLoja } from '../dia-no-fuso.js'

export type SweepSubscriptionDeps = {
  readonly subscriptions: SubscriptionRepository
  readonly politica: PoliticaDeAssinatura
  /** Ausente sem a conta do Asaas: ai so o relogio decide. */
  readonly provider?: Pick<
    SubscriptionProvider,
    'openInvoice' | 'settledInvoices' | 'cancelSubscription'
  >
  /** Ausente sem envio: o aviso fica so na faixa do painel. */
  readonly avisar?: AvisarLojistaDeps
}

export type ResultadoDaVarredura = {
  /** `null` quando a empresa nao tem assinatura — estado normal e comum. */
  readonly status: SubscriptionStatus | null
  readonly mudou: boolean
  readonly motivo: string
  /** O aviso que vale hoje — o mesmo da faixa do painel. */
  readonly aviso: SubscriptionNotice | null
  /** O que aconteceu com o e-mail dele. `null` quando nao havia o que mandar. */
  readonly envio: DesfechoDoAviso | 'falhou' | null
  /** Por que o e-mail nao saiu, para o log. */
  readonly motivoDaFalha: string | null
}

/**
 * O tempo passando sobre UMA assinatura — RF-111, RF-117.
 *
 * Uma empresa por chamada, de proposito: quem percorre os tenants e o
 * consumidor do worker, com `list_company_ids()`, e cada passada entra por
 * `withTenant`. Assim toda ESCRITA desta varredura continua sob RLS — nao ha
 * caminho aqui que grave dado de tenant sem tenant no contexto.
 *
 * ## A decisao nao mora aqui
 *
 * Quem decide o proximo estado e `avancar`, que e puro e testado estado a
 * estado. Este caso de uso e a ponte: le, pergunta, grava o que mudou. Um
 * `if` de regra aqui seria a segunda resposta para "esta loja esta
 * bloqueada?".
 *
 * ## Idempotente por construcao
 *
 * Rodar duas vezes no mesmo dia nao muda nada na segunda: `avancar` devolve
 * `mudou: false` quando o estado ja e o que deveria ser. Varredura que nao
 * suporta ser repetida e varredura que ninguem pode reexecutar depois de uma
 * falha no meio.
 *
 * ## O relogio, e o cuidado com o dia
 *
 * O prazo do lojista e um DIA de calendario, e `hojeDaLoja` responde no fuso
 * dele: em UTC, uma varredura entre 21h e meia-noite restringiria a loja um
 * dia antes do combinado.
 *
 * ## A ordem importa
 *
 * 1. pergunta ao provedor o que a loja deve (quem pagou nao e bloqueado);
 * 2. o relogio decide o estado;
 * 3. o aviso sai pelo estado NOVO — no dia do bloqueio, o e-mail diz
 *    "bloqueada", e nao "vai ser".
 *
 * E-mail que falha nao desfaz nem impede nada: o estado ja esta gravado, a
 * faixa do painel mostra o mesmo aviso, e amanha a varredura tenta de novo.
 */
export async function sweepSubscription(
  deps: SweepSubscriptionDeps,
  ctx: ExecutionContext,
): Promise<ResultadoDaVarredura> {
  let gravada = await deps.subscriptions.findByCompany(ctx.companyId)

  /* Cancelamento que parou no meio: a loja pediu, e a recorrencia ainda cobra no
     provedor. Termina antes de qualquer outra coisa — NR-305. */
  if (gravada !== undefined && gravada.cancelledAt !== null && deps.provider !== undefined) {
    await concluirCancelamento({ ...deps, provider: deps.provider }, ctx)
    gravada = await deps.subscriptions.findByCompany(ctx.companyId)
  }

  if (gravada === undefined) {
    return {
      status: null,
      mudou: false,
      motivo: 'Empresa sem assinatura.',
      aviso: null,
      envio: null,
      motivoDaFalha: null,
    }
  }

  const conferida =
    deps.provider === undefined
      ? gravada
      : await conciliarComProvedor({ ...deps, provider: deps.provider }, gravada, ctx.now)

  const hoje = hojeDaLoja(ctx.now)
  const transicao = avancar(paraDecidir(conferida), { tipo: 'tempo_passou', hoje }, deps.politica)
  const restrictedAt = transicao.status === 'restricted' ? ctx.now : null

  if (transicao.mudou) {
    await deps.subscriptions.updateStatus({
      companyId: ctx.companyId,
      status: transicao.status,
      /*
       * A passagem do tempo so leva a `cancelled` a loja que PEDIU para cancelar
       * e usou o que tinha pago (NR-305): a data que fica e a do pedido. Nos
       * outros casos nao ha encerramento a registrar.
       */
      restrictedAt,
      cancelledAt:
        transicao.status === 'cancelled' ? new Date(conferida.cancelledAt ?? ctx.now) : null,
      updatedAt: ctx.now,
    })
  }

  const assinatura = transicao.mudou
    ? {
        ...conferida,
        status: transicao.status,
        restrictedAt: restrictedAt === null ? null : restrictedAt.toISOString(),
      }
    : conferida
  const aviso = avisoDoDia(paraDecidir(assinatura), hoje, deps.politica)

  let envio: ResultadoDaVarredura['envio'] = null
  let motivoDaFalha: string | null = null
  if (aviso !== null && deps.avisar !== undefined) {
    try {
      envio = await avisarLojista(deps.avisar, { assinatura, aviso, agora: ctx.now })
    } catch (erro) {
      envio = 'falhou'
      motivoDaFalha = motivoDoErro(erro)
    }
  }

  /* Por ultimo: a lista das pagas alimenta a comissao de quem indicou, e um
     tropeco aqui nao pode segurar o estado nem o aviso da loja — NR-279. */
  if (deps.provider !== undefined) await registrarPagas(deps.subscriptions, deps.provider, ctx)

  return {
    status: assinatura.status,
    mudou: assinatura.status !== gravada.status,
    motivo: transicao.motivo,
    aviso,
    envio,
    motivoDaFalha,
  }
}

/**
 * As mensalidades pagas, copiadas do provedor uma vez por dia — NR-279.
 *
 * Perguntar a lista inteira, e nao anotar cada aviso, e o que faz a conta
 * fechar: pago por boleto, por Pix na tela, com o aviso perdido ou estornado
 * depois, o provedor responde a mesma coisa. Gravar de novo nao muda nada.
 */
async function registrarPagas(
  subscriptions: SubscriptionRepository,
  provider: Pick<SubscriptionProvider, 'settledInvoices'>,
  ctx: ExecutionContext,
): Promise<void> {
  const vinculo = await subscriptions.providerSubscriptionIdOf(ctx.companyId)
  if (vinculo === null) return
  const invoices = await provider.settledInvoices(vinculo)
  if (invoices.length === 0) return
  await subscriptions.recordSettledInvoices({ companyId: ctx.companyId, invoices })
}
