import { fetch } from 'expo/fetch'
import { File, Paths } from 'expo-file-system'
import { isAvailableAsync, shareAsync } from 'expo-sharing'
import { API_URL } from './api'
import type { Arquivo } from './arquivos-api'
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

/** Abre um anexo de chamado pelo compartilhar do celular — NR-285. */
export function compartilharArquivo(
  caminho: string,
  arquivo: Pick<Arquivo, 'fileName' | 'contentType'>,
): Promise<{ ok: true } | { ok: false; erro: string }> {
  return baixarECompartilhar({
    caminho,
    /* O nome vem de quem enviou: barra nele viraria pasta no aparelho. */
    nome: arquivo.fileName.replace(/[\\/:*?"<>|]/g, '-'),
    mimeType: arquivo.contentType,
    titulo: 'Anexo do chamado',
    erro: 'Não foi possível abrir o anexo. Confira a conexão e tente de novo.',
  })
}

/** Quantos registros de cada tipo vieram no pacote, com o nome para a tela. */
export type ConteudoDaExportacao = readonly { readonly nome: string; readonly registros: number }[]

/**
 * O conteudo do pacote, que a api manda no cabecalho porque o corpo e o arquivo.
 * Cabecalho ausente ou ilegivel vira lista vazia: o arquivo ja esta no aparelho,
 * e o manifesto dentro dele traz a mesma conta.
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

/**
 * Todos os dados da empresa num `.zip` — LGPD art. 18, NR-284.
 *
 * Nao usa `File.downloadFileAsync`: ele so faz `GET`, e a exportacao e `POST`
 * porque grava na trilha de auditoria.
 */
export async function exportarDados(): Promise<
  { ok: true; conteudo: ConteudoDaExportacao } | { ok: false; erro: string }
> {
  const SEM_CONEXAO = 'Sem conexão com o servidor. Verifique a internet e tente de novo.'
  const token = await lerToken()
  try {
    const resposta = await fetch(`${API_URL}/privacidade/exportacoes`, {
      method: 'POST',
      headers: token === null ? {} : { authorization: `Bearer ${token}` },
    })
    if (!resposta.ok) {
      const corpo = (await resposta.json().catch(() => null)) as {
        error?: { message?: string }
      } | null
      return { ok: false, erro: corpo?.error?.message ?? SEM_CONEXAO }
    }

    /* Um nome so: a exportacao seguinte substitui a anterior, em vez de deixar
       varias copias da base no aparelho. */
    const arquivo = new File(Paths.cache, 'eibuddy-dados.zip')
    if (arquivo.exists) arquivo.delete()
    arquivo.create()
    arquivo.write(await resposta.bytes())

    if (!(await isAvailableAsync())) {
      return { ok: false, erro: 'Este aparelho não permite compartilhar arquivos.' }
    }
    await shareAsync(arquivo.uri, {
      mimeType: 'application/zip',
      dialogTitle: 'Dados da empresa',
    })
    return { ok: true, conteudo: lerConteudo(resposta.headers.get('x-exportacao-conteudo')) }
  } catch {
    return { ok: false, erro: SEM_CONEXAO }
  }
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
