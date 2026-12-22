import { baixarArquivo } from './exportar-api'

/**
 * Exportacao completa — NR-086, NR-284, RF-125, RF-126, LGPD art. 18.
 *
 * O pacote e um `.zip` que baixa na hora: nada fica guardado no servidor.
 */

/** Quantos registros de cada tipo vieram no pacote, com o nome para a tela. */
export type ConteudoDaExportacao = readonly { readonly nome: string; readonly registros: number }[]

/**
 * O conteudo do pacote, que a api manda no cabecalho porque o corpo e o arquivo.
 *
 * Cabecalho ausente ou ilegivel vira lista vazia, e nao erro: o pacote ja foi
 * baixado, e o manifesto dentro dele traz a mesma conta.
 */
export function lerConteudo(cabecalho: string | null): ConteudoDaExportacao {
  if (cabecalho === null) return []
  try {
    const lista = JSON.parse(decodeURIComponent(cabecalho)) as [string, number][]
    return lista.map(([nome, registros]) => ({ nome, registros }))
  } catch {
    return []
  }
}

export async function exportarDados(): Promise<
  { ok: true; conteudo: ConteudoDaExportacao } | { ok: false; erro: string }
> {
  const r = await baixarArquivo(
    '/api/privacidade/exportacoes',
    'eibuddy-dados.zip',
    'Não foi possível exportar os dados.',
    'POST',
  )
  if (!r.ok) return r
  return { ok: true, conteudo: lerConteudo(r.cabecalhos.get('x-exportacao-conteudo')) }
}

/** Total de registros do pacote — o numero que a tela mostra. */
export const totalDeRegistros = (conteudo: ConteudoDaExportacao): number =>
  conteudo.reduce((soma, c) => soma + c.registros, 0)
