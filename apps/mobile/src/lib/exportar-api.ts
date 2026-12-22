import { File, Paths } from 'expo-file-system'
import { isAvailableAsync, shareAsync } from 'expo-sharing'
import { API_URL } from './api'
import { lerToken } from './session'

/**
 * Exportar listas em CSV ou PDF — NR-155, as mesmas rotas do web. O arquivo e
 * montado no servidor; aqui ele e baixado e entregue ao compartilhar do
 * celular (WhatsApp, e-mail, Drive).
 */

export type ListaExportavel =
  | 'clientes'
  | 'produtos'
  | 'vendas'
  | 'faturamento'
  | 'ranking-clientes'
  | 'ranking-produtos'
  | 'dre'

const CAMINHOS: Record<ListaExportavel, string> = {
  clientes: '/clientes/exportar',
  produtos: '/produtos/exportar',
  vendas: '/sales/exportar',
  faturamento: '/relatorios/faturamento/exportar',
  'ranking-clientes': '/relatorios/ranking/clientes/exportar',
  'ranking-produtos': '/relatorios/ranking/produtos/exportar',
  dre: '/relatorios/dre/exportar',
}

export async function exportarLista(
  lista: ListaExportavel,
  formato: 'csv' | 'pdf',
  filtros: Record<string, string | undefined> = {},
): Promise<{ ok: true } | { ok: false; erro: string }> {
  const query = new URLSearchParams({ formato })
  for (const [k, v] of Object.entries(filtros)) if (v !== undefined && v !== '') query.set(k, v)

  return baixarECompartilhar({
    caminho: `${CAMINHOS[lista]}?${query.toString()}`,
    nome: `${lista}.${formato}`,
    mimeType: formato === 'csv' ? 'text/csv' : 'application/pdf',
    titulo: 'Exportar',
    erro: 'Não foi possível exportar. Confira a conexão e tente de novo.',
  })
}

/**
 * O XML da nota da venda, para mandar ao contador — RNF-037, NR-267. `nota` e a
 * NFC-e, `nfse` a de servico.
 */
export function compartilharXmlDaNota(
  vendaId: string,
  qual: 'nota' | 'nfse',
): Promise<{ ok: true } | { ok: false; erro: string }> {
  return baixarECompartilhar({
    caminho: `/vendas/${encodeURIComponent(vendaId)}/${qual}/xml`,
    nome: `${qual === 'nota' ? 'nfce' : 'nfse'}-${vendaId}.xml`,
    mimeType: 'application/xml',
    titulo: 'XML da nota',
    erro: 'O XML desta nota ainda não está disponível. Tente de novo em alguns minutos.',
  })
}

async function baixarECompartilhar(o: {
  caminho: string
  nome: string
  mimeType: string
  titulo: string
  erro: string
}): Promise<{ ok: true } | { ok: false; erro: string }> {
  const token = await lerToken()
  try {
    const arquivo = await File.downloadFileAsync(
      `${API_URL}${o.caminho}`,
      new File(Paths.cache, o.nome),
      {
        idempotent: true,
        ...(token === null ? {} : { headers: { authorization: `Bearer ${token}` } }),
      },
    )
    if (!(await isAvailableAsync())) {
      return { ok: false, erro: 'Este aparelho não permite compartilhar arquivos.' }
    }
    await shareAsync(arquivo.uri, { mimeType: o.mimeType, dialogTitle: o.titulo })
    return { ok: true }
  } catch {
    return { ok: false, erro: o.erro }
  }
}
