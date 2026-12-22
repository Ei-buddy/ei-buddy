import { VERSAO_DA_META } from '@na-regua/whatsapp'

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
      } catch {
        return { situacao: 'nao-conferido', motivo: 'a OpenAI nao respondeu' }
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
  opcoes: { readonly apiToken: string; readonly phoneNumberId: string },
  buscar: Buscar = fetch,
): () => Promise<SituacaoDoNumero> {
  return async () => {
    let r: Response
    try {
      r = await buscar(
        `https://graph.facebook.com/${VERSAO_DA_META}/${encodeURIComponent(opcoes.phoneNumberId)}?fields=quality_rating`,
        {
          headers: { authorization: `Bearer ${opcoes.apiToken}` },
          signal: AbortSignal.timeout(ESPERA_MS),
        },
      )
    } catch {
      return { situacao: 'nao-conferido', motivo: 'a Meta nao respondeu' }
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
