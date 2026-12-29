import { bffFetch } from './bff-fetch'
import { ErroDaCobranca } from './cobranca-pix'
import { diaLocal, formatDate } from './format'

/**
 * A assinatura lida do SERVIDOR — NR-216, RF-117.
 *
 * Antes a web lia `demo:subscription-status` do armazenamento do navegador:
 * um valor que so o proprio cadastro escrevia ("trial" ou "active") e que
 * nenhuma cobrança, atraso ou restricao chegava a mudar. Agora a fonte e
 * `GET /assinatura`.
 *
 * Tipos locais, e nao importados de `@na-regua/contracts`: o bundler do Next
 * nao resolve os imports `.js` do pacote. O teste confere que `podeEscrever`
 * daqui responde igual ao do contrato para os cinco estados.
 */

export type EstadoDaAssinatura = 'trial' | 'active' | 'overdue' | 'restricted' | 'cancelled'

export const ESTADOS_DA_ASSINATURA: readonly EstadoDaAssinatura[] = [
  'trial',
  'active',
  'overdue',
  'restricted',
  'cancelled',
]

export type Assinatura = {
  companyId: string
  planCode: string
  status: EstadoDaAssinatura
  trialEndsAt: string | null
  currentPeriodEndsAt: string | null
  couponId: string | null
  restrictedAt: string | null
  cancelledAt: string | null
  nextDueDate: string | null
}

export type SituacaoDaAssinatura = {
  subscription: Assinatura | null
  status: EstadoDaAssinatura | null
  canWrite: boolean
  /** O aviso de hoje. Ausente em servidor mais antigo que a tela. */
  notice?: AvisoDaMensalidade | null
}

/** Sem assinatura nenhuma: o caso de toda loja enquanto a cobranca nao liga (QST-002). */
export const SEM_ASSINATURA: SituacaoDaAssinatura = {
  subscription: null,
  status: null,
  canWrite: true,
}

/**
 * A leitura que o painel usa, separando os dois jeitos de NAO ter resposta.
 *
 * - `'sem-empresa'` (401/403): sessao sem loja ativa — o Super Admin que saiu
 *   de uma loja, por exemplo. Nao ha o que restringir, e a situacao da loja
 *   anterior nao pode ficar na tela.
 * - `null`: falha de rede ou do servidor. Quem chama MANTEM o ultimo valor:
 *   trocar por "liberado" desbloquearia uma loja restrita a cada oscilacao.
 */
export async function lerAssinaturaDoServidor(): Promise<
  SituacaoDaAssinatura | 'sem-empresa' | null
> {
  let resposta: Response
  try {
    resposta = await bffFetch('/api/assinatura', { credentials: 'same-origin' })
  } catch {
    return null
  }
  if (resposta.status === 401 || resposta.status === 403) return 'sem-empresa'
  if (!resposta.ok) return null
  return (await resposta.json().catch(() => null)) as SituacaoDaAssinatura | null
}

/**
 * Espelho de `podeEscrever` do contrato: atrasada AINDA escreve.
 *
 * A tela antiga bloqueava em "overdue" — o oposto da regra. Entre o
 * vencimento e a restricao ha um prazo de tolerancia inteiro (RF-116), e ele
 * so serve se a loja continuar funcionando durante ele.
 */
export function podeEscrever(status: EstadoDaAssinatura | null): boolean {
  return status === null || status === 'trial' || status === 'active' || status === 'overdue'
}

/** Data de um `timestamptz` no fuso de quem olha (o corte em "T" daria o dia em UTC). */
export function diaDoInstante(valor: string): string {
  return formatDate(diaLocal(new Date(valor)))
}

/**
 * Ate quando a loja que PEDIU para cancelar ainda funciona — NR-305. Nulo para
 * quem nao pediu, e para quem ja encerrou.
 */
export function funcionaAte(a: Assinatura | null | undefined): string | null {
  if (a == null || a.cancelledAt === null || a.status === 'cancelled') return null
  return a.currentPeriodEndsAt === null ? null : formatDate(a.currentPeriodEndsAt.slice(0, 10))
}

/** O que acontece ao cancelar, dito ANTES de confirmar: depende do que ja foi pago. */
export function consequenciaDeCancelar(a: Assinatura): string {
  const resto = 'Depois disso, você continua podendo ver e exportar tudo.'
  if (a.status === 'trial' && a.trialEndsAt !== null) {
    return `Nada será cobrado, e a loja funciona até o fim do teste, em ${diaDoInstante(a.trialEndsAt)}. ${resto}`
  }
  if (a.status === 'active' && a.nextDueDate !== null) {
    return `Não haverá nova cobrança, e a loja funciona até ${formatDate(a.nextDueDate)}, o fim do período que você já pagou. ${resto}`
  }
  return 'A fatura em aberto é cancelada, e a loja deixa de registrar vendas e lançamentos agora. Você continua podendo ver e exportar tudo.'
}

export type Tom = 'positive' | 'warning' | 'negative' | 'neutral'

export type ResumoDaAssinatura = {
  rotulo: string
  detalhe: string
  tom: Tom
}

/**
 * Como a situacao aparece para a LOJA — rotulo curto, detalhe e tom.
 *
 * Num lugar so porque a mesma frase aparece no painel de assinatura e na
 * faixa de aviso; duas versoes divergiriam no primeiro ajuste de texto.
 */
export function resumoDaAssinatura(s: SituacaoDaAssinatura): ResumoDaAssinatura {
  const a = s.subscription
  const ate = funcionaAte(a)
  if (ate !== null) {
    return {
      rotulo: 'Cancelada',
      detalhe: `a loja funciona até ${ate} · não haverá nova cobrança`,
      tom: 'warning',
    }
  }

  switch (s.status) {
    case null:
      return {
        rotulo: 'Liberado',
        detalhe: 'acesso completo · a cobrança da mensalidade ainda não começou',
        tom: 'positive',
      }
    case 'trial':
      return {
        rotulo: 'Em teste',
        detalhe:
          a?.trialEndsAt != null
            ? `teste grátis até ${diaDoInstante(a.trialEndsAt)}`
            : 'período de teste grátis',
        tom: 'positive',
      }
    case 'active':
      return {
        rotulo: 'Em dia',
        detalhe:
          a?.nextDueDate != null
            ? `próximo vencimento em ${formatDate(a.nextDueDate)}`
            : 'acesso completo',
        tom: 'positive',
      }
    case 'overdue':
      return {
        rotulo: 'Pagamento atrasado',
        detalhe:
          a?.nextDueDate != null
            ? `venceu em ${formatDate(a.nextDueDate)} · o acesso continua durante a tolerância`
            : 'o acesso continua durante a tolerância',
        tom: 'warning',
      }
    case 'restricted':
      return {
        rotulo: 'Acesso restrito',
        detalhe:
          a?.restrictedAt != null
            ? `desde ${diaDoInstante(a.restrictedAt)} · seus dados continuam salvos`
            : 'seus dados continuam salvos',
        tom: 'negative',
      }
    case 'cancelled':
      return {
        rotulo: 'Assinatura cancelada',
        detalhe: 'você ainda pode ver e exportar tudo',
        tom: 'negative',
      }
  }
}

/* ------------------------------------------------------------------------
 * O aviso de hoje — RF-111, RF-116, NR-262
 *
 * Quem decide QUAL aviso e o servidor, pelos prazos que so ele conhece; aqui
 * so se escreve a frase. O mesmo texto na web e no app (os dois arquivos tem
 * esta funcao igual, e o teste de cada um confere todos os tipos do contrato).
 * ---------------------------------------------------------------------- */

export type TipoDeAviso = 'trial_ending' | 'invoice_due' | 'overdue' | 'block_soon' | 'restricted'

export type AvisoDaMensalidade = {
  kind: TipoDeAviso
  /** O ultimo dia do que o aviso trata; nulo para quem ja esta bloqueado. */
  date: string | null
  daysLeft: number
}

export type TextoDoAviso = { titulo: string; detalhe: string; acao: string; urgente: boolean }

/** "hoje", "amanha" ou a data: o jeito que se fala de um prazo perto. */
function quandoVence(a: AvisoDaMensalidade): string {
  if (a.daysLeft === 0) return 'hoje'
  if (a.daysLeft === 1) return 'amanhã'
  return `em ${formatDate(a.date)}`
}

/**
 * A frase do aviso, ou nulo quando nao ha o que avisar. Encerrada nao tem
 * aviso do servidor, mas continua com a faixa: a loja nao escreve.
 */
export function textoDoAviso(s: SituacaoDaAssinatura): TextoDoAviso | null {
  const a = s.notice ?? null
  const venceu = s.subscription?.nextDueDate ?? null

  if (a === null) {
    if (s.status !== 'overdue' && s.status !== 'restricted' && s.status !== 'cancelled') return null
    const resumo = resumoDaAssinatura(s)
    return {
      titulo: resumo.rotulo,
      detalhe: `${resumo.detalhe.charAt(0).toUpperCase()}${resumo.detalhe.slice(1)}.`,
      acao: s.status === 'cancelled' ? 'Ver assinatura' : 'Regularizar pagamento',
      urgente: s.status !== 'overdue',
    }
  }

  switch (a.kind) {
    case 'trial_ending':
      return {
        titulo: `Seu teste grátis acaba ${quandoVence(a)}`,
        detalhe:
          'Escolha um plano para continuar sem parar. A primeira mensalidade só vence no fim do teste.',
        acao: 'Escolher plano',
        urgente: a.daysLeft <= 1,
      }
    case 'invoice_due':
      return {
        titulo: `Sua mensalidade vence ${quandoVence(a)}`,
        detalhe: 'O pagamento é por Pix e é confirmado na hora.',
        acao: 'Ver fatura',
        urgente: false,
      }
    case 'overdue':
      return {
        titulo: 'Mensalidade atrasada',
        detalhe: `Venceu em ${formatDate(venceu)}. A loja continua funcionando até ${formatDate(a.date)}.`,
        acao: 'Regularizar pagamento',
        urgente: false,
      }
    case 'block_soon':
      return {
        titulo:
          a.daysLeft === 0 ? 'Último dia antes do bloqueio' : 'O acesso será restrito em breve',
        detalhe: `A mensalidade venceu em ${formatDate(venceu)}. Depois de ${formatDate(a.date)}, a loja deixa de registrar vendas e lançamentos.`,
        acao: 'Regularizar pagamento',
        urgente: true,
      }
    case 'restricted':
      return {
        titulo: 'Acesso restrito',
        detalhe:
          venceu === null
            ? 'O teste grátis terminou sem um plano. Escolha um plano e pague para voltar na hora; seus dados continuam salvos.'
            : `A mensalidade de ${formatDate(venceu)} está em aberto. Pague para voltar na hora; seus dados continuam salvos.`,
        acao: venceu === null ? 'Escolher plano' : 'Regularizar pagamento',
        urgente: true,
      }
  }
}

/* ------------------------------------------------------------------------
 * Plataforma: quem esta em dia, em teste, atrasado ou restrito.
 * --------------------------------------------------------------------- */

/** Rotulo curto por estado, para a lista da plataforma. */
export const ROTULO_DO_ESTADO: Record<EstadoDaAssinatura | 'sem', string> = {
  trial: 'Em teste',
  active: 'Em dia',
  overdue: 'Atrasada',
  restricted: 'Restrita',
  cancelled: 'Cancelada',
  sem: 'Sem assinatura',
}

export const TOM_DO_ESTADO: Record<EstadoDaAssinatura | 'sem', Tom> = {
  trial: 'neutral',
  active: 'positive',
  overdue: 'warning',
  restricted: 'negative',
  cancelled: 'neutral',
  sem: 'neutral',
}

/**
 * Os filtros da plataforma. "Inadimplentes" junta atrasada e restrita: as
 * duas devem dinheiro, e e a lista que alguem da equipe abre para cobrar.
 */
export type GrupoDeAssinatura = 'todas' | 'inadimplentes' | 'trial' | 'active' | 'cancelled' | 'sem'

export const GRUPOS_DE_ASSINATURA: readonly { valor: GrupoDeAssinatura; rotulo: string }[] = [
  { valor: 'todas', rotulo: 'Todas' },
  { valor: 'inadimplentes', rotulo: 'Inadimplentes' },
  { valor: 'trial', rotulo: 'Em teste' },
  { valor: 'active', rotulo: 'Em dia' },
  { valor: 'cancelled', rotulo: 'Canceladas' },
  { valor: 'sem', rotulo: 'Sem assinatura' },
]

export function estaNoGrupo(status: EstadoDaAssinatura | null, grupo: GrupoDeAssinatura): boolean {
  switch (grupo) {
    case 'todas':
      return true
    case 'inadimplentes':
      return status === 'overdue' || status === 'restricted'
    case 'sem':
      return status === null
    default:
      return status === grupo
  }
}

export function contarPorGrupo(
  estados: readonly (EstadoDaAssinatura | null)[],
): Record<GrupoDeAssinatura, number> {
  const contagem = {} as Record<GrupoDeAssinatura, number>
  for (const { valor } of GRUPOS_DE_ASSINATURA) {
    contagem[valor] = estados.filter((s) => estaNoGrupo(s, valor)).length
  }
  return contagem
}

/** A data que importa para cada estado, na lista da plataforma. */
export function dataQueImporta(e: {
  subscriptionStatus: EstadoDaAssinatura | null
  trialEndsAt: string | null
  nextDueDate: string | null
  restrictedAt: string | null
}): string | null {
  switch (e.subscriptionStatus) {
    case 'trial':
      return e.trialEndsAt === null ? null : `teste até ${diaDoInstante(e.trialEndsAt)}`
    case 'active':
      return e.nextDueDate === null ? null : `vence em ${formatDate(e.nextDueDate)}`
    case 'overdue':
      return e.nextDueDate === null ? null : `venceu em ${formatDate(e.nextDueDate)}`
    case 'restricted':
      return e.restrictedAt === null ? null : `restrita desde ${diaDoInstante(e.restrictedAt)}`
    default:
      return null
  }
}

/* ------------------------------------------------------------------------
 * Planos, assinar e pagar a mensalidade — NR-063, NR-075
 *
 * Tipos locais pelo mesmo motivo dos de cima (o bundler do Next nao resolve
 * o pacote de contratos). O teste confere os precos contra o contrato.
 * ---------------------------------------------------------------------- */

export type CodigoDoPlano = 'completo' | 'uma-nota' | 'sem-nota'

export type Plano = {
  code: CodigoDoPlano
  name: string
  monthlyPriceCents: number
  description: string
}

export type PaginaDePlanos = {
  /** A cobranca esta ligada neste servidor? Desligada, nao ha "Assinar". */
  available: boolean
  plans: Plano[]
  subscription: Assinatura | null
  /**
   * O cupom do cadastro, enquanto vale para a primeira mensalidade — NR-278.
   * Opcional: a api da versao anterior nao manda o campo.
   */
  signupCoupon?: { code: string; discountPercent: number } | null
}

export type SituacaoDaFatura = 'pending' | 'overdue' | 'paid' | 'cancelled'

export type Fatura = {
  invoiceId: string
  amountCents: number
  dueDate: string
  status: SituacaoDaFatura
  /** Pix pronto do provedor; nulo quando ele nao gerou Pix para a fatura. */
  pix: { payload: string; qrCodePng: string; expiresAt: string | null } | null
}

export type PreviaDoCupom =
  | {
      status: 'applied'
      couponId: string
      code: string
      discountCents: number
      finalCents: number
      cycles: number
    }
  | { status: 'rejected'; rejection: { code: string; message: string } }

/** Erro com a mensagem que o servidor escreveu para a tela. */
export class ErroDaAssinatura extends ErroDaCobranca {}

async function lerOuFalhar<T>(resposta: Response): Promise<T> {
  const corpo = (await resposta.json().catch(() => null)) as
    (T & { error?: { message?: string } }) | null
  if (!resposta.ok) {
    throw new ErroDaAssinatura(
      corpo?.error?.message ?? 'Não deu para falar com o servidor agora. Tente de novo.',
    )
  }
  return corpo as T
}

export async function listarPlanos(): Promise<PaginaDePlanos> {
  return lerOuFalhar(await bffFetch('/api/assinatura/planos', { credentials: 'same-origin' }))
}

/** Escolhe (ou troca) o plano. Assinar NAO ativa: quem ativa e o pagamento. */
export async function assinarPlano(
  planCode: CodigoDoPlano,
  couponCode?: string,
): Promise<Assinatura> {
  const r = await lerOuFalhar<{ subscription: Assinatura }>(
    await bffFetch('/api/assinatura', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(
        couponCode === undefined || couponCode.trim() === ''
          ? { planCode }
          : { planCode, couponCode },
      ),
    }),
  )
  return r.subscription
}

/** Cancela a mensalidade. Devolve a assinatura como ficou, com ate quando funciona. */
export async function cancelarAssinatura(): Promise<Assinatura> {
  const r = await lerOuFalhar<{ subscription: Assinatura }>(
    await bffFetch('/api/assinatura', { method: 'DELETE', credentials: 'same-origin' }),
  )
  return r.subscription
}

export async function faturaEmAberto(): Promise<Fatura | null> {
  const r = await lerOuFalhar<{ invoice: Fatura | null }>(
    await bffFetch('/api/assinatura/fatura', { credentials: 'same-origin' }),
  )
  return r.invoice
}

export async function situacaoDaFatura(invoiceId: string): Promise<SituacaoDaFatura> {
  const r = await lerOuFalhar<{ status: SituacaoDaFatura }>(
    await bffFetch(`/api/assinatura/fatura/${encodeURIComponent(invoiceId)}`, {
      credentials: 'same-origin',
    }),
  )
  return r.status
}

export async function previaDoCupom(codigo: string, plano: CodigoDoPlano): Promise<PreviaDoCupom> {
  return lerOuFalhar(
    await bffFetch(
      `/api/assinatura/cupom/${encodeURIComponent(codigo.trim())}?plano=${encodeURIComponent(plano)}`,
      { credentials: 'same-origin' },
    ),
  )
}

export type PreviasPorPlano = Partial<Record<CodigoDoPlano, PreviaDoCupom>>

/** A previa em cada plano. O servidor calcula cada uma: a tela nao refaz a conta. */
export async function previasDoCupom(
  codigo: string,
  planos: readonly Pick<Plano, 'code'>[],
): Promise<PreviasPorPlano> {
  const lista = await Promise.all(
    planos.map(async (p) => [p.code, await previaDoCupom(codigo, p.code)] as const),
  )
  return Object.fromEntries(lista)
}

/** "30%" ou "12,5%". */
export const percentual = (pontos: number): string => `${String(pontos).replace('.', ',')}%`

/** "R$ 89,00" a partir de centavos. */
export function reaisDeCentavos(centavos: number): string {
  return (centavos / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
}
