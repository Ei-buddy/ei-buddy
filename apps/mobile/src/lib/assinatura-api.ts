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
        detalhe: 'seus dados continuam salvos',
        tom: 'negative',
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

/** Como a fatura aparece: valor, vencimento e o que fazer. */
export function resumoDaFatura(f: Fatura): { titulo: string; detalhe: string; tom: Tom } {
  const valor = reaisDeCentavos(f.amountCents)
  const vencimento = formatDate(f.dueDate)
  if (f.status === 'overdue') {
    return {
      titulo: `${valor} · venceu em ${vencimento}`,
      detalhe: 'Pague pelo site para não perder o acesso depois da tolerância.',
      tom: 'warning',
    }
  }
  if (f.status === 'paid') {
    return { titulo: `${valor} · paga`, detalhe: `Vencimento em ${vencimento}.`, tom: 'positive' }
  }
  return {
    titulo: `${valor} · vence em ${vencimento}`,
    detalhe: 'O pagamento por Pix é feito no site.',
    tom: 'neutral',
  }
}
