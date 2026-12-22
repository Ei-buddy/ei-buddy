import { chamarApi } from './api'

/**
 * Cadastro de fornecedor — NR-191, as mesmas rotas do web
 * (`/cadastros/fornecedores`; `/fornecedores` e a busca por proximidade).
 */

type Resultado<T> = { ok: true; dados: T } | { ok: false; erro: string }

export type FornecedorCadastrado = {
  id: string
  name: string
  tradeName: string | null
  document: string | null
  stateRegistration: string | null
  email: string | null
  phone: string | null
  contactName: string | null
  address: {
    zipCode: string | null
    street: string | null
    number: string | null
    complement: string | null
    district: string | null
    city: string | null
    state: string | null
  }
  notes: string | null
  isActive: boolean
}

/** Campo vazio nao vai no cadastro; na edicao vira `null`. */
export type DadosDoFornecedor = {
  name: string
  tradeName?: string | null
  document?: string | null
  stateRegistration?: string | null
  email?: string | null
  phone?: string | null
  contactName?: string | null
  address?: Record<string, string>
  notes?: string | null
  isActive?: boolean
}

const ROTA = '/cadastros/fornecedores'

export async function listarFornecedores(opcoes: {
  termo?: string
  incluirInativos?: boolean
}): Promise<Resultado<FornecedorCadastrado[]>> {
  const q = new URLSearchParams()
  if (opcoes.termo?.trim()) q.set('q', opcoes.termo.trim())
  if (opcoes.incluirInativos) q.set('somenteAtivos', 'false')
  const r = await chamarApi<{ suppliers: FornecedorCadastrado[] }>(
    `${ROTA}${q.toString() ? `?${q.toString()}` : ''}`,
  )
  return r.ok ? { ok: true, dados: r.dados.suppliers } : { ok: false, erro: r.message }
}

export async function salvarFornecedor(
  dados: DadosDoFornecedor,
  id?: string,
): Promise<Resultado<FornecedorCadastrado>> {
  const r = await chamarApi<FornecedorCadastrado>(
    id === undefined ? ROTA : `${ROTA}/${encodeURIComponent(id)}`,
    { method: id === undefined ? 'POST' : 'PATCH', body: dados },
  )
  return r.ok ? { ok: true, dados: r.dados } : { ok: false, erro: r.message }
}

export async function excluirFornecedor(id: string): Promise<Resultado<null>> {
  const r = await chamarApi<unknown>(`${ROTA}/${encodeURIComponent(id)}`, { method: 'DELETE' })
  return r.ok ? { ok: true, dados: null } : { ok: false, erro: r.message }
}

const soDigitos = (t: string) => t.replace(/\D/g, '')

/** O nome que aparece no produto e na compra: o fantasia, quando ha. */
export const nomeDoFornecedor = (f: FornecedorCadastrado) => f.tradeName ?? f.name

/** So digitos e pontuacao de CNPJ/CPF, com 11 ou mais digitos. */
export function pareceDocumento(texto: string): boolean {
  const t = texto.trim()
  return /^[\d./\s-]+$/.test(t) && soDigitos(t).length >= 11
}
