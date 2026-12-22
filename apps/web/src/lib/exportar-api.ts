/**
 * Baixar uma lista exportada — NR-155.
 *
 * Nao passa por `pedir()`: ele le a resposta como JSON, e um CSV ou PDF
 * quebraria ali. O sucesso e um ARQUIVO, que ja sai como download.
 */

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
): Promise<{ ok: true } | { ok: false; erro: string }> {
  let resposta: Response
  try {
    resposta = await fetch(url, { credentials: 'same-origin' })
  } catch {
    return { ok: false, erro: 'Sem conexão. Verifique sua internet.' }
  }

  if (!resposta.ok) {
    const corpo = (await resposta.json().catch(() => ({}))) as { error?: { message?: string } }
    return { ok: false, erro: corpo.error?.message ?? erroPadrao }
  }

  const endereco = URL.createObjectURL(await resposta.blob())
  const link = document.createElement('a')
  link.href = endereco
  link.download = nomeDoArquivo(resposta.headers.get('content-disposition')) ?? nomePadrao
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(endereco)
  return { ok: true }
}
