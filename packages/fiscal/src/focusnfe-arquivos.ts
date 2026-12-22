import { ErroDeIntegracao } from '@na-regua/contracts'
import { autorizacaoFocus, falhaDoProvedor, provedorIndisponivel } from './focusnfe-http.js'
import {
  type AmbienteFocusNfe,
  type CredenciaisFocusNfe,
  FOCUS_NFE_URLS,
} from './focusnfe-issuer.js'

/**
 * Baixar o XML de uma nota na Focus — RNF-037, NR-267.
 *
 * A API devolve `caminho_xml_nota_fiscal`, relativo ao mesmo servidor em que a
 * nota saiu (`/arquivos/...`). O endereco vem do provedor e fica guardado no
 * banco, entao ele e tratado como dado, e nao como URL de confianca: o token da
 * loja so vai para o servidor da Focus.
 */
export function criarBaixadorDeXmlFocus(opcoes: {
  readonly ambiente: AmbienteFocusNfe
  readonly credenciais: Pick<CredenciaisFocusNfe, 'tokenDe'>
  readonly fetch?: typeof globalThis.fetch
  readonly timeoutMs?: number
}): { download(companyId: string, path: string): Promise<string | undefined> } {
  const buscar = opcoes.fetch ?? globalThis.fetch
  const base = new URL(FOCUS_NFE_URLS[opcoes.ambiente])

  return {
    download: async (companyId, path) => {
      const operacao = `GET ${path}`
      const falha = (mensagem: string, status?: number) =>
        new ErroDeIntegracao(mensagem, {
          provedor: 'focusnfe',
          operacao,
          ...(status === undefined ? {} : { status }),
        })

      const url = new URL(path, base)
      /* `//outro.servidor/x` e `https://...` resolvem para fora da Focus. */
      if (url.origin !== base.origin) throw falha('Endereco do XML fora da Focus NFe.')

      const token = await opcoes.credenciais.tokenDe(companyId)
      if (token === undefined) throw falha('Empresa sem token de emissao para baixar o XML.')

      let resposta: Response
      let texto: string
      try {
        /* O redirecionamento para o armazenamento da Focus (S3) e seguido, e o
           `fetch` NAO leva o cabecalho de autorizacao para outro servidor. */
        resposta = await buscar(url, {
          headers: { authorization: autorizacaoFocus(token) },
          signal: AbortSignal.timeout(opcoes.timeoutMs ?? 20_000),
        })
        texto = await resposta.text()
      } catch (erro) {
        throw falha(
          `A Focus NFe nao respondeu ao baixar o XML: ${erro instanceof Error ? erro.message : ''}`,
        )
      }

      /* Ainda sem arquivo: a nota acabou de sair e o provedor o esta montando. */
      if (resposta.status === 404) return undefined
      if (provedorIndisponivel(resposta.status)) {
        throw falhaDoProvedor(resposta.status, operacao, texto.slice(0, 500))
      }
      if (!resposta.ok) {
        throw falha(`A Focus NFe recusou o XML (${resposta.status}).`, resposta.status)
      }
      return texto
    },
  }
}
