import { chamarApi } from './api'
import { diaLocal, formatDate } from './format'

/**
 * A assinatura lida do SERVIDOR — NR-216, RF-117. O mesmo da web
 * (`apps/web/src/lib/assinatura-api.ts`), com as mesmas frases.
 *
 * O app nem perguntava: a tela de Assinatura mostrava so o preco do plano.
 * Agora le `GET /assinatura`, e a Plataforma ve a situacao de cada loja.
 *
 * Tipos locais, e nao importados de `@na-regua/contracts`, como no resto do
 * app. O teste confere que `podeEscrever` daqui responde igual ao do
 * contrato para os cinco estados.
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

/** A leitura da loja ativa. Leitura vale em todos os estados, inclusive restrita. */
export async function carregarAssinatura(): Promise<
  { ok: true; dados: SituacaoDaAssinatura } | { ok: false; erro: string }
> {
  const r = await chamarApi<SituacaoDaAssinatura>('/assinatura')
  return r.ok ? { ok: true, dados: r.dados } : { ok: false, erro: r.message }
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
 * so se escreve a frase. Os titulos sao os da web; os detalhes nao mandam
 * escolher plano nem pagar, porque Google e Apple reprovam o app que leva a um
 * pagamento fora da loja deles (`docs/engenharia/app-nas-lojas.md`).
 * ---------------------------------------------------------------------- */

export type TipoDeAviso = 'trial_ending' | 'invoice_due' | 'overdue' | 'block_soon' | 'restricted'

export type AvisoDaMensalidade = {
  kind: TipoDeAviso
  /** O ultimo dia do que o aviso trata; nulo para quem ja esta bloqueado. */
  date: string | null
  daysLeft: number
}

export type TextoDoAviso = { titulo: string; detalhe: string; urgente: boolean }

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
      urgente: s.status !== 'overdue',
    }
  }

  switch (a.kind) {
    case 'trial_ending':
      return {
        titulo: `Seu teste grátis acaba ${quandoVence(a)}`,
        detalhe:
          'Sem um plano, a loja deixa de registrar vendas e lançamentos. Seus dados continuam salvos.',
        urgente: a.daysLeft <= 1,
      }
    case 'invoice_due':
      return {
        titulo: `Sua mensalidade vence ${quandoVence(a)}`,
        detalhe: 'O valor e o vencimento estão em Assinatura.',
        urgente: false,
      }
    case 'overdue':
      return {
        titulo: 'Mensalidade atrasada',
        detalhe: `Venceu em ${formatDate(venceu)}. A loja continua funcionando até ${formatDate(a.date)}.`,
        urgente: false,
      }
    case 'block_soon':
      return {
        titulo:
          a.daysLeft === 0 ? 'Último dia antes do bloqueio' : 'O acesso será restrito em breve',
        detalhe: `A mensalidade venceu em ${formatDate(venceu)}. Depois de ${formatDate(a.date)}, a loja deixa de registrar vendas e lançamentos.`,
        urgente: true,
      }
    case 'restricted':
      return {
        titulo: 'Acesso restrito',
        detalhe:
          venceu === null
            ? 'O teste grátis terminou sem um plano. Seus dados continuam salvos.'
            : `A mensalidade de ${formatDate(venceu)} está em aberto. O acesso volta assim que o pagamento for confirmado; seus dados continuam salvos.`,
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
 * Planos e fatura da mensalidade — NR-063, NR-075
 *
 * O app MOSTRA os planos, o plano da loja e a fatura em aberto; escolher o
 * plano e pagar ficam no site (a tela explica por que). Os precos vem do
 * servidor, e o teste confere os tipos daqui contra o contrato.
 * ---------------------------------------------------------------------- */

export type CodigoDoPlano = 'completo' | 'uma-nota' | 'sem-nota'

export type Plano = {
  code: CodigoDoPlano
  name: string
  monthlyPriceCents: number
  description: string
}

export type PaginaDePlanos = {
  /** A cobranca esta ligada neste servidor? */
  available: boolean
  plans: Plano[]
  subscription: Assinatura | null
  /** O cupom do cadastro, enquanto vale para a primeira mensalidade — NR-278. */
  signupCoupon?: { code: string; discountPercent: number } | null
}

export type SituacaoDaFatura = 'pending' | 'overdue' | 'paid' | 'cancelled'

export type Fatura = {
  invoiceId: string
  amountCents: number
  dueDate: string
  status: SituacaoDaFatura
  pix: { payload: string; qrCodePng: string; expiresAt: string | null } | null
}

export async function carregarPlanos(): Promise<
  { ok: true; dados: PaginaDePlanos } | { ok: false; erro: string }
> {
  const r = await chamarApi<PaginaDePlanos>('/assinatura/planos')
  return r.ok ? { ok: true, dados: r.dados } : { ok: false, erro: r.message }
}

/**
 * A fatura em aberto. Erro de leitura vira `null` com o motivo: a tela segue
 * mostrando os planos mesmo quando o provedor de cobranca nao responde.
 */
export async function carregarFatura(): Promise<
  { ok: true; dados: Fatura | null } | { ok: false; erro: string }
> {
  const r = await chamarApi<{ invoice: Fatura | null }>('/assinatura/fatura')
  return r.ok ? { ok: true, dados: r.dados.invoice } : { ok: false, erro: r.message }
}

/** Cancela a mensalidade — NR-305. Devolve a assinatura como ficou. */
export async function cancelarAssinatura(): Promise<
  { ok: true; dados: Assinatura } | { ok: false; erro: string }
> {
  const r = await chamarApi<{ subscription: Assinatura }>('/assinatura', { method: 'DELETE' })
  return r.ok ? { ok: true, dados: r.dados.subscription } : { ok: false, erro: r.message }
}

/** "R$ 89,00" a partir de centavos. */
export function reaisDeCentavos(centavos: number): string {
  return (centavos / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
}

/** O nome do plano da loja, ou nulo enquanto ela nao escolheu (ainda no teste). */
export function planoDaLoja(pagina: PaginaDePlanos): Plano | null {
  const a = pagina.subscription
  if (a === null || a.nextDueDate === null) return null
  return pagina.plans.find((p) => p.code === a.planCode) ?? null
}

/** Como a fatura aparece: valor, vencimento e o que muda para a loja. */
export function resumoDaFatura(f: Fatura): { titulo: string; detalhe: string; tom: Tom } {
  const valor = reaisDeCentavos(f.amountCents)
  const vencimento = formatDate(f.dueDate)
  if (f.status === 'overdue') {
    return {
      titulo: `${valor} · venceu em ${vencimento}`,
      detalhe: 'O acesso continua durante a tolerância.',
      tom: 'warning',
    }
  }
  if (f.status === 'paid') {
    return { titulo: `${valor} · paga`, detalhe: `Vencimento em ${vencimento}.`, tom: 'positive' }
  }
  return {
    titulo: `${valor} · vence em ${vencimento}`,
    detalhe: 'A situação muda aqui assim que o pagamento é confirmado.',
    tom: 'neutral',
  }
}
