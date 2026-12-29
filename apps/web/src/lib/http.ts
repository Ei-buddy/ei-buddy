import { bffFetch } from './bff-fetch'
import { noteFailedRequest } from './error-capture'

/**
 * O pedido do navegador ao BFF, num lugar so.
 *
 * Nasceu privado dentro de `financeiro-api` (NR-074) e saiu daqui quando a
 * conciliacao (NR-076) precisou do mesmo. Copiar seria o caminho curto e a
 * primeira coisa a divergir e a MENSAGEM de falha de rede: metade das telas
 * diria "Sem conexao" e a outra metade "Erro ao carregar", para a mesma coisa.
 */

export type Resultado<T> =
  | { ok: true; dados: T }
  /** `status` falta quando nem houve resposta. */
  | { ok: false; erro: string; status?: number; code?: string }

export async function pedir<T>(caminho: string, init?: RequestInit): Promise<Resultado<T>> {
  let resposta: Response

  try {
    resposta = await bffFetch(caminho, {
      ...init,
      headers: { 'content-type': 'application/json', ...init?.headers },
      /* O token esta num cookie `httpOnly`: sem isto ele nao acompanha o
         pedido e toda chamada volta 401. */
      credentials: 'same-origin',
    })
  } catch {
    return { ok: false, erro: 'Sem conexão. Verifique sua internet.' }
  }

  const corpo = (await resposta.json().catch(() => ({}))) as {
    error?: { code?: string; message?: string; fields?: { message?: string }[] }
    requestId?: string
  }

  if (!resposta.ok) {
    if (resposta.status >= 500) noteFailedRequest(corpo.requestId)
    /* Quando o servidor diz QUAL campo recusou, e essa a mensagem util: so
       "Confira os campos indicados", num formulario que nao indica campo
       nenhum, deixava o lojista sem saber o que corrigir. */
    const doCampo = corpo.error?.fields?.find((f) => f.message)?.message
    return {
      ok: false,
      erro: doCampo ?? corpo.error?.message ?? 'Não foi possível carregar.',
      status: resposta.status,
      ...(corpo.error?.code === undefined ? {} : { code: corpo.error.code }),
    }
  }

  return { ok: true, dados: corpo as unknown as T }
}
