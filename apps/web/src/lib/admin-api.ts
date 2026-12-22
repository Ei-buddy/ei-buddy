import type { EstadoDaAssinatura } from './assinatura-api'
import { pedir, type Resultado } from './http'
import type { FairPrice, PainPoint, UsesSystem } from './waitlist-api'

/**
 * O painel do Super Admin — ADR-0007, RF-131.
 *
 * "Entrar como" e a troca de sessao auditada: depois de `entrarNaEmpresa`, o
 * `/api/session` GET passa a devolver a empresa escolhida, e toda tela de
 * negocio funciona normalmente — nenhuma delas sabe que quem esta do outro
 * lado e Super Admin.
 */

export type EmpresaListada = {
  id: string
  legalName: string
  tradeName: string | null
  cnpj: string
  isActive: boolean
  createdAt: string
  /* A assinatura de cada loja — NR-216. Os quatro nulos quando a loja nao
     tem assinatura (o caso de todas enquanto a cobranca nao liga). */
  subscriptionStatus: EstadoDaAssinatura | null
  trialEndsAt: string | null
  nextDueDate: string | null
  restrictedAt: string | null
}

export type SuperAdmin = {
  userId: string
  name: string
  email: string
  grantedAt: string
}

export const listarEmpresas = (): Promise<Resultado<{ companies: EmpresaListada[] }>> =>
  pedir('/api/admin/empresas')

export const entrarNaEmpresa = (
  companyId: string,
  justification: string,
): Promise<Resultado<{ activeCompanyId: string; role: string }>> =>
  pedir('/api/admin/entrar', {
    method: 'POST',
    body: JSON.stringify({ companyId, justification }),
  })

export const sairDoModoAdmin = (): Promise<Resultado<{ activeCompanyId: null }>> =>
  pedir('/api/admin/sair', { method: 'POST' })

export const listarSuperAdmins = (): Promise<Resultado<{ admins: SuperAdmin[] }>> =>
  pedir('/api/admin/super-admins')

export const convidarSuperAdmin = (
  email: string,
  name?: string,
): Promise<Resultado<{ userId: string; created: boolean; temporaryPassword?: string }>> =>
  pedir('/api/admin/super-admins', {
    method: 'POST',
    body: JSON.stringify(name === undefined ? { email } : { email, name }),
  })

/**
 * Tira o acesso de Super Admin — ADR-0007.
 *
 * A api recusa revogar a si mesmo: sem essa guarda o ultimo Super Admin
 * deixaria a plataforma sem ninguem que possa administrar.
 */
export const revogarSuperAdmin = (userId: string): Promise<Resultado<void>> =>
  pedir(`/api/admin/super-admins/${userId}`, { method: 'DELETE' })

/* -------------------------------------------------------------------------- */
/* Lista de espera do pre-lancamento — NR-111                                 */
/* -------------------------------------------------------------------------- */

export type RespostaListaVip = {
  id: string
  name: string
  businessType: string | null
  phone: string
  expectation: string
  painPoints: PainPoint[]
  painPointOther: string | null
  usesSystem: UsesSystem | null
  usesSystemOther: string | null
  fairPrice: FairPrice | null
  wantsUpdates: boolean
  createdAt: string
}

export type PaginaDaListaVip = {
  entries: RespostaListaVip[]
  total: number
  page: number
  pageSize: number
}

export const listarRespostasListaVip = (
  params: { q?: string; page?: number; pageSize?: number } = {},
): Promise<Resultado<PaginaDaListaVip>> => {
  const query = new URLSearchParams()
  if (params.q) query.set('q', params.q)
  if (params.page) query.set('page', String(params.page))
  if (params.pageSize) query.set('pageSize', String(params.pageSize))
  const qs = query.toString()
  return pedir(`/api/admin/lista-vip${qs === '' ? '' : `?${qs}`}`)
}

export type ContagemPorChave<T extends string> = { value: T; count: number }

export type ResumoDaListaVip = {
  total: number
  painPoints: ContagemPorChave<PainPoint>[]
  usesSystem: ContagemPorChave<UsesSystem>[]
  fairPrice: ContagemPorChave<FairPrice>[]
  perDay: { date: string; count: number }[]
}

export const resumoListaVip = (): Promise<Resultado<ResumoDaListaVip>> =>
  pedir('/api/admin/lista-vip/resumo')

/* --- Usuarios da plataforma — NR-121 ---------------------------------- */

export type PapelNaLoja = 'owner' | 'staff' | 'accountant'

export const ROTULO_PAPEL: Record<PapelNaLoja, string> = {
  owner: 'Dono',
  staff: 'Funcionário',
  accountant: 'Contador',
}

export type UsuarioDaPlataforma = {
  userId: string
  name: string
  email: string
  isActive: boolean
  createdAt: string
  isPlatformAdmin: boolean
  /** Nulo em quem nunca entrou. */
  lastAccessAt: string | null
  companies: { companyId: string; name: string; role: PapelNaLoja }[]
}

export type PaginaDeUsuarios = {
  users: UsuarioDaPlataforma[]
  total: number
  page: number
  pageSize: number
}

export const listarUsuariosDaPlataforma = (
  params: { q?: string; page?: number; pageSize?: number } = {},
): Promise<Resultado<PaginaDeUsuarios>> => {
  const query = new URLSearchParams()
  if (params.q) query.set('q', params.q)
  if (params.page) query.set('page', String(params.page))
  if (params.pageSize) query.set('pageSize', String(params.pageSize))
  const qs = query.toString()
  return pedir(`/api/admin/usuarios${qs === '' ? '' : `?${qs}`}`)
}

/** Resultado do envio de teste — achado do QA ("os e-mails nao funcionam"). */
export type ResultadoDoTesteDeEmail = {
  /** `log` = o servidor nao manda e-mail nenhum, so escreve no log. */
  mode: 'smtp' | 'log'
  sent: boolean
  /** Por que nao saiu, nas palavras do servidor de e-mail. */
  reason: string | null
}

export const enviarEmailDeTeste = (to: string): Promise<Resultado<ResultadoDoTesteDeEmail>> =>
  pedir('/api/admin/email-teste', { method: 'POST', body: JSON.stringify({ to }) })

/* --- Filas do sistema — RNF-062, NR-275 -------------------------------- */

export type FilaDoSistema = {
  name: string
  label: string
  waiting: number
  active: number
  delayed: number
  failed: number
}

export type PedidoQueFalhou = {
  queue: string
  queueLabel: string
  id: string
  companyId: string | null
  /** Nulo nas rotinas que passam por todas as lojas. */
  companyName: string | null
  reason: string
  attempts: number
  failedAt: string | null
}

export type FilasDoSistema = { queues: FilaDoSistema[]; failed: PedidoQueFalhou[] }

export const carregarFilas = (): Promise<Resultado<FilasDoSistema>> => pedir('/api/admin/filas')

/** A api aceita cem por vez: `lote` corta, e a tela repete se sobrar. */
export const LOTE_DE_PEDIDOS = 100

export const resolverPedidos = (
  action: 'retry' | 'discard',
  pedidos: readonly Pick<PedidoQueFalhou, 'queue' | 'id'>[],
): Promise<Resultado<{ done: number; missing: number }>> =>
  pedir('/api/admin/filas', {
    method: 'POST',
    body: JSON.stringify({
      action,
      jobs: pedidos.slice(0, LOTE_DE_PEDIDOS).map(({ queue, id }) => ({ queue, id })),
    }),
  })

/** O que dizer depois da acao, contando o que ja tinha saido da lista. */
export function resumoDaAcao(
  action: 'retry' | 'discard',
  { done, missing }: { done: number; missing: number },
): string {
  const feito =
    action === 'retry'
      ? `${done} ${done === 1 ? 'pedido voltou' : 'pedidos voltaram'} para a fila.`
      : `${done} ${done === 1 ? 'pedido descartado' : 'pedidos descartados'}.`
  return missing === 0
    ? feito
    : `${feito} ${missing} já não ${missing === 1 ? 'estava' : 'estavam'} na lista.`
}
