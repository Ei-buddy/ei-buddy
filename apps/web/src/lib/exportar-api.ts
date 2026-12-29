/**
 * Baixar uma lista exportada — NR-155.
 *
 * Nao passa por `pedir()`: ele le a resposta como JSON, e um CSV ou PDF
 * quebraria ali. O sucesso e um ARQUIVO, que ja sai como download.
 */

import { bffFetch } from './bff-fetch'

export type ListaExportavel =
  | 'clientes'
  | 'produtos'
  | 'vendas'
  | 'faturamento'
  | 'ranking-clientes'
  | 'ranking-produtos'
  | 'dre'

export type Formato = 'csv' | 'pdf'

const nomeDoArquivo = (cd: string | null): string | null =>
  cd === null ? null : (/filename="([^"]+)"/.exec(cd)?.[1] ?? null)

export async function baixarExportacao(
  lista: ListaExportavel,
  formato: Formato,
  filtros: Record<string, string | undefined> = {},
): Promise<{ ok: true } | { ok: false; erro: string }> {
  const query = new URLSearchParams({ formato })
  for (const [k, v] of Object.entries(filtros)) if (v !== undefined && v !== '') query.set(k, v)

  return baixarArquivo(
    `/api/exportar/${lista}?${query.toString()}`,
    `${lista}.${formato}`,
    'Não foi possível exportar.',
  )
}

/**
 * Baixa um arquivo do BFF com o nome que o servidor deu. A falha vem em JSON, e
 * vira a frase dela — um link direto abriria o JSON na tela.
 */
export async function baixarArquivo(
  url: string,
  nomePadrao: string,
  erroPadrao: string,
  method: 'GET' | 'POST' = 'GET',
): Promise<{ ok: true; cabecalhos: Headers } | { ok: false; erro: string }> {
  let resposta: Response
  let conteudo: Blob
  try {
    resposta = await bffFetch(url, { method, credentials: 'same-origin' })
    if (!resposta.ok) {
      const corpo = (await resposta.json().catch(() => ({}))) as { error?: { message?: string } }
      return { ok: false, erro: corpo.error?.message ?? erroPadrao }
    }
    /* Dentro do `try`: a conexao pode cair no meio do arquivo. */
    conteudo = await resposta.blob()
  } catch {
    return { ok: false, erro: 'Sem conexão. Verifique sua internet.' }
  }

  const endereco = URL.createObjectURL(conteudo)
  const link = document.createElement('a')
  link.href = endereco
  link.download = nomeDoArquivo(resposta.headers.get('content-disposition')) ?? nomePadrao
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(endereco)
  return { ok: true, cabecalhos: resposta.headers }
}
