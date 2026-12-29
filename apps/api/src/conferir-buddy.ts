import { ENDERECO_DA_META, VERSAO_DA_META } from '@na-regua/whatsapp'

/**
 * O Buddy responde? — NR-286.
 *
 * Faltava na conferencia do deploy: a chave do modelo so existia se alguem a
 * tivesse posto a mao no servidor, e nada dizia se ela estava la, se valia, ou
 * se a conta tinha credito. Os tres casos aparecem para o lojista como a mesma
 * tela muda.
 *
 * Aqui so se pergunta e se traduz a resposta; quem decide a gravidade e
 * `conferirIntegracoes`.
 */

type Buscar = typeof fetch

const ESPERA_MS = 20_000

/**
 * Por que o pedido nao chegou — NR-291. VPS sem saida, nome que nao resolve e
 * chave com caractere invalido davam a mesma frase, e pedem consertos diferentes.
 *
 * So o CODIGO do erro, nunca a mensagem: a do `fetch` para cabecalho invalido
 * traz o valor inteiro, e o valor aqui e a chave. Este texto vai para o log do
 * GitHub Actions, que e publico.
 */
function porQueNaoRespondeu(erro: unknown): string {
  if (!(erro instanceof Error)) return 'motivo desconhecido'
  if (erro.name === 'TimeoutError') return `tempo esgotado em ${ESPERA_MS / 1000} s`
  const codigo = (erro.cause as { code?: unknown } | undefined)?.code
  if (typeof codigo === 'string') return codigo
  return erro instanceof TypeError && erro.cause === undefined
    ? 'a chave cadastrada tem caractere invalido'
    : erro.name
}

export type SituacaoDoModelo =
  | { readonly situacao: 'responde' }
  | { readonly situacao: 'chave-recusada' | 'sem-credito' | 'modelo-indisponivel' }
  | { readonly situacao: 'nao-conferido'; readonly motivo: string }

export type ConsultaDoModelo = {
  readonly modelo: string
  readonly perguntar: () => Promise<SituacaoDoModelo>
}

/**
 * Uma pergunta minima, de verdade.
 *
 * Listar os modelos seria de graca, e nao pegaria o caso mais comum: a chave
 * vale, o modelo existe, e a conta esta sem credito. Isso so aparece quando se
 * pede uma resposta. Custa uma fracao de centavo por deploy.
 */
export function criarConsultaDoModelo(
  opcoes: { readonly apiKey: string; readonly modelo: string },
  buscar: Buscar = fetch,
): ConsultaDoModelo {
  const { apiKey, modelo } = opcoes
  const [provedor, ...resto] = modelo.split('/')

  return {
    modelo,
    perguntar: async () => {
      if (provedor !== 'openai') {
        return { situacao: 'nao-conferido', motivo: `provedor ${provedor} sem conferencia` }
      }

      let r: Response
      try {
        r = await buscar('https://api.openai.com/v1/responses', {
          method: 'POST',
          headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            model: resto.join('/'),
            input: 'Responda apenas: ok',
            max_output_tokens: 16,
            store: false,
          }),
          signal: AbortSignal.timeout(ESPERA_MS),
        })
      } catch (erro) {
        return {
          situacao: 'nao-conferido',
          motivo: `a OpenAI nao respondeu (${porQueNaoRespondeu(erro)})`,
        }
      }

      if (r.ok) return { situacao: 'responde' }
      const corpo = (await r.json().catch(() => null)) as { error?: { code?: string } } | null
      if (r.status === 401) return { situacao: 'chave-recusada' }
      if (corpo?.error?.code === 'insufficient_quota') return { situacao: 'sem-credito' }
      if (r.status === 403 || r.status === 404) return { situacao: 'modelo-indisponivel' }
      return { situacao: 'nao-conferido', motivo: `a OpenAI respondeu ${r.status}` }
    },
  }
}

export type SituacaoDoNumero =
  | { readonly situacao: 'no-ar'; readonly qualidade: string | null }
  | { readonly situacao: 'recusado'; readonly motivo: string }
  | { readonly situacao: 'nao-conferido'; readonly motivo: string }

/** O numero do WhatsApp, perguntado a Meta com o mesmo token do envio. */
export function criarConsultaDoNumero(
  opcoes: {
    readonly apiToken: string
    readonly phoneNumberId: string
    readonly baseUrl?: string
  },
  buscar: Buscar = fetch,
): () => Promise<SituacaoDoNumero> {
  return async () => {
    let r: Response
    try {
      r = await buscar(
        `${opcoes.baseUrl ?? ENDERECO_DA_META}/${VERSAO_DA_META}/${encodeURIComponent(opcoes.phoneNumberId)}?fields=quality_rating`,
        {
          headers: { authorization: `Bearer ${opcoes.apiToken}` },
          signal: AbortSignal.timeout(ESPERA_MS),
        },
      )
    } catch (erro) {
      return {
        situacao: 'nao-conferido',
        motivo: `a Meta nao respondeu (${porQueNaoRespondeu(erro)})`,
      }
    }

    const corpo = (await r.json().catch(() => null)) as {
      quality_rating?: string
      error?: { code?: number }
    } | null
    if (r.ok) return { situacao: 'no-ar', qualidade: corpo?.quality_rating ?? null }
    /* 190 = token vencido ou revogado; 100 = id que o token nao enxerga. */
    if (corpo?.error?.code === 190) {
      return { situacao: 'recusado', motivo: 'o token venceu ou foi revogado' }
    }
    if (corpo?.error?.code === 100 || r.status === 404) {
      return { situacao: 'recusado', motivo: 'o token nao enxerga este Phone Number ID' }
    }
    return { situacao: 'nao-conferido', motivo: `a Meta respondeu ${r.status}` }
  }
}
