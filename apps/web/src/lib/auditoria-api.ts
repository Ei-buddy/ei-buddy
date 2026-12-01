import { pedir, type Resultado } from './http'

/**
 * Trilha de auditoria contra a api — US-061.
 *
 * Tipos locais, e nao importados de `@na-regua/contracts`: o bundler do Next
 * nao resolve os imports `.js` do codigo-fonte daquele pacote em tempo de
 * execucao (mesma razao de `lib/legal.ts`).
 */

export type AcaoDaTrilha =
  | 'created'
  | 'updated'
  | 'deleted'
  | 'cancelled'
  | 'access_granted'
  | 'anonymized'
  | 'data_export'
  | 'session_started'
  | 'session_ended'

export type RegistroDaTrilha = {
  id: string
  entity: string
  entityId: string
  action: AcaoDaTrilha
  actorId: string
  /** Nulo quando quem agiu nao existe mais — a acao continua valendo. */
  actorName: string | null
  channel: string
  occurredAt: string
  before: Record<string, unknown> | null
  after: Record<string, unknown> | null
}

export type PaginaDaTrilha = {
  entries: RegistroDaTrilha[]
  total: number
  page: number
  pageSize: number
}

export type FiltroDaTrilha = {
  entity?: string
  actorId?: string
  action?: AcaoDaTrilha
  /** Instantes ISO — a tela converte o dia local antes de chamar. */
  from?: string
  to?: string
  page: number
  pageSize: number
}

export const ROTULO_ACAO: Record<AcaoDaTrilha, string> = {
  created: 'Criou',
  updated: 'Alterou',
  deleted: 'Excluiu',
  cancelled: 'Cancelou',
  access_granted: 'Deu acesso',
  anonymized: 'Anonimizou',
  data_export: 'Exportou os dados',
  session_started: 'Entrou',
  session_ended: 'Saiu',
}

/**
 * As entidades que hoje gravam na trilha.
 *
 * Nome do glossario (o que esta no banco) para o nome que o lojista usa. Uma
 * entidade nova que comece a gravar e nao esteja aqui aparece pelo nome
 * tecnico — feio, mas visivel, que e melhor que sumir da tela.
 */
export const ROTULO_ENTIDADE: Record<string, string> = {
  Account: 'Plano de contas',
  BankStatement: 'Extrato bancário',
  Company: 'Empresa',
  Customer: 'Cliente',
  FixedCost: 'Custo fixo',
  VariableCost: 'Custo variável',
  Payable: 'Conta a pagar',
  Product: 'Produto',
  CrmCard: 'CRM',
  Appointment: 'Agenda',
  Receivable: 'Conta a receber',
  Sale: 'Venda',
  User: 'Acesso de usuário',
}

export const ROTULO_CANAL: Record<string, string> = {
  app: 'App ou site',
  whatsapp: 'WhatsApp',
  api: 'Integração',
  job: 'Automático',
}

export function listarTrilha(filtro: FiltroDaTrilha): Promise<Resultado<PaginaDaTrilha>> {
  const params = new URLSearchParams()
  for (const [chave, valor] of Object.entries(filtro)) {
    if (valor !== undefined && valor !== '') params.set(chave, String(valor))
  }
  return pedir(`/api/auditoria?${params.toString()}`)
}

/* --- Quem agiu na loja — a tela abre por aqui ------------------------- */

export type PessoaDaTrilha = {
  actorId: string
  /** Nulo quando o autor nao existe mais — a trilha sobrevive a ele. */
  actorName: string | null
  entries: number
  lastActionAt: string
}

export const listarPessoasDaTrilha = (): Promise<Resultado<{ actors: PessoaDaTrilha[] }>> =>
  pedir('/api/auditoria/pessoas')

/* --- Auditoria da plataforma — NR-251, DEC-033 ------------------------- */

/**
 * A mesma pessoa, vista em todas as lojas: `companies` diz em quantas ela
 * agiu. So o Super Admin recebe isto — a api confere, e o banco de novo.
 */
export type PessoaDaPlataforma = PessoaDaTrilha & { companies: number }

/** Um registro com a loja onde aconteceu. `companyName` e nulo se a loja sumiu. */
export type RegistroDaPlataforma = RegistroDaTrilha & {
  companyId: string
  companyName: string | null
}

export type PaginaDaPlataforma = Omit<PaginaDaTrilha, 'entries'> & {
  entries: RegistroDaPlataforma[]
}

export const listarPessoasDaPlataforma = (): Promise<Resultado<{ actors: PessoaDaPlataforma[] }>> =>
  pedir('/api/admin/auditoria/pessoas')

export function listarTrilhaDaPlataforma(
  filtro: FiltroDaTrilha,
): Promise<Resultado<PaginaDaPlataforma>> {
  const params = new URLSearchParams()
  for (const [chave, valor] of Object.entries(filtro)) {
    if (valor !== undefined && valor !== '') params.set(chave, String(valor))
  }
  return pedir(`/api/admin/auditoria?${params.toString()}`)
}
