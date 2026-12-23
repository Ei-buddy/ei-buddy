import { noteApiResponse } from './error-capture'
import { expirarSessao, lerToken } from './session'

/**
 * Cliente HTTP do aplicativo — NR-070.
 *
 * Diferente do web, aqui NAO ha BFF: o app fala direto com a api e manda o
 * token no `Authorization`. A diferenca nao e descuido — no web o intermediario
 * existe para o token nunca chegar ao JavaScript da pagina, onde um XSS o
 * levaria. Num app nativo nao ha essa superficie, e o token fica no
 * armazenamento seguro do sistema (Keychain no iOS, Keystore no Android).
 */

/**
 * Base da api.
 *
 * `EXPO_PUBLIC_` porque no app tudo que roda esta no aparelho — nao existe
 * "variavel de servidor" aqui, e fingir que existe seria pior: alguem guardaria
 * um segredo achando que ele nao vaza.
 */
export const API_URL = process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:3333'

type EnvelopeDeErro = {
  error?: { code?: string; message?: string }
  requestId?: string
}

export type Resposta<T> =
  | { readonly ok: true; readonly dados: T }
  | {
      readonly ok: false
      readonly status: number
      readonly code: string
      readonly message: string
      /** Corpo bruto: nem tudo num 4xx e detalhe do erro — ver o web. */
      readonly corpo: unknown
    }

/**
 * Mensagem generica quando a api nao responde.
 *
 * No celular isso e comum e nao e defeito: o balcao tem sinal ruim. A mensagem
 * fala de conexao, e nao de erro do sistema, porque a acao de quem le e
 * diferente — esperar e tentar de novo, nao chamar o suporte.
 */
const SEM_CONEXAO = 'Sem conexão com o servidor. Verifique a internet e tente de novo.'

type OpcoesDaChamada = {
  method?: string
  body?: unknown
  /**
   * Chave de idempotencia — RNF-043.
   *
   * Obrigatoria em `POST /sales`. Quem chama e responsavel por REUSAR a
   * mesma chave ao tentar de novo: gerar uma nova a cada tentativa faz o
   * cabecalho existir e nao proteger nada, que e pior que nao te-lo, porque
   * parece protegido.
   */
  idempotencyKey?: string
  /** Um arquivo no lugar do JSON — NR-285. */
  arquivo?: { readonly bytes: Uint8Array<ArrayBuffer>; readonly tipo: string }
  /** Quanto esperar a resposta. Passado o prazo, o app a da como perdida. */
  timeoutMs?: number
}

export async function chamarApi<T>(
  caminho: string,
  opcoes: OpcoesDaChamada = {},
): Promise<Resposta<T>> {
  const { timeoutMs, ...pedido } = opcoes
  if (timeoutMs === undefined) return pedirApi(caminho, pedido)
  const prazo = new AbortController()
  const relogio = setTimeout(() => prazo.abort(), timeoutMs)
  try {
    return await pedirApi(caminho, { ...pedido, signal: prazo.signal })
  } finally {
    clearTimeout(relogio)
  }
}

async function pedirApi<T>(
  caminho: string,
  opcoes: Omit<OpcoesDaChamada, 'timeoutMs'> & { readonly signal?: AbortSignal },
): Promise<Resposta<T>> {
  const token = await lerToken()

  let resposta: Response
  try {
    resposta = await fetch(`${API_URL}${caminho}`, {
      method: opcoes.method ?? 'GET',
      headers: {
        /* So com corpo: o Fastify recusa content-type JSON com corpo vazio, e
           todo POST/DELETE sem corpo (sair do modo admin, aceitar conexao,
           excluir) falhava. */
        ...(opcoes.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(opcoes.arquivo === undefined ? {} : { 'content-type': opcoes.arquivo.tipo }),
        ...(token === null ? {} : { authorization: `Bearer ${token}` }),
        ...(opcoes.idempotencyKey === undefined
          ? {}
          : { 'idempotency-key': opcoes.idempotencyKey }),
      },
      ...(opcoes.body === undefined ? {} : { body: JSON.stringify(opcoes.body) }),
      ...(opcoes.arquivo === undefined ? {} : { body: opcoes.arquivo.bytes }),
      ...(opcoes.signal === undefined ? {} : { signal: opcoes.signal }),
    })
  } catch {
    return { ok: false, status: 0, code: 'OFFLINE', message: SEM_CONEXAO, corpo: null }
  }

  if (resposta.ok) {
    /* 204 nao tem corpo: `json()` lancaria, e um cancelamento que deu certo
       apareceria na tela como falta de conexao. */
    noteApiResponse(resposta.status, undefined)
    if (resposta.status === 204) return { ok: true, dados: undefined as T }
    try {
      return { ok: true, dados: (await resposta.json()) as T }
    } catch {
      /* O servidor atendeu e a resposta se cortou no caminho. Para quem espera e o
         mesmo que nao ter resposta; lancar deixaria a tela presa — TRI-017. */
      return { ok: false, status: 0, code: 'UNREADABLE', message: SEM_CONEXAO, corpo: null }
    }
  }

  /* Rota com sessao so responde 401 quando a SESSAO nao vale; senha errada, no
     login, tambem — e ali nao ha sessao para encerrar. */
  if (resposta.status === 401 && token !== null && caminho !== '/auth/login') {
    await expirarSessao(token)
  }

  const corpo = (await resposta.json().catch(() => null)) as EnvelopeDeErro | null
  noteApiResponse(resposta.status, corpo?.requestId)

  return {
    ok: false,
    status: resposta.status,
    code: corpo?.error?.code ?? 'UNKNOWN',
    /* A mensagem da api ja vem em PT-BR e pensada para a tela (RNF-054).
       Reescrever aqui criaria duas versoes da mesma frase. */
    message: corpo?.error?.message ?? SEM_CONEXAO,
    corpo,
  }
}
