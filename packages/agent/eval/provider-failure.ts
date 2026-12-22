/**
 * De quem é a culpa quando o turno quebra — spec 015, "OpenAI fora do ar".
 *
 * Falha do provedor para a rodada e não conta contra o Buddy. Todo o resto conta,
 * inclusive o 400: é pedido malformado, e quem o montou fomos nós.
 */
export type ProviderFailureCode =
  'unreachable' | 'unavailable' | 'rate-limited' | 'timeout' | 'key-rejected' | 'model-unavailable'

export type ProviderFailure = {
  readonly code: ProviderFailureCode
  readonly httpStatus?: number
}

/** Texto nosso: a mensagem do provedor pode citar parte da chave. */
export const PROVIDER_FAILURE_LABELS: Readonly<Record<ProviderFailureCode, string>> = {
  unreachable: 'não foi possível conectar ao provedor',
  unavailable: 'o provedor está fora do ar ou respondeu algo inválido',
  'rate-limited': 'o provedor recusou por limite de uso ou falta de crédito',
  timeout: 'o provedor não respondeu a tempo',
  'key-rejected': 'o provedor recusou a chave',
  'model-unavailable': 'o provedor não oferece esse modelo para esta chave',
}

type ErrorLike = {
  readonly name?: unknown
  readonly code?: unknown
  readonly statusCode?: unknown
  readonly cause?: unknown
}

const NETWORK_CODES =
  /^(ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|EPIPE|UND_ERR_SOCKET)$/
const TIMEOUT_CODES = /^(ETIMEDOUT|UND_ERR_(CONNECT|HEADERS|BODY)_TIMEOUT)$/
const TIMEOUT_NAMES = /^(TimeoutError|AbortError)$/
/** O erro HTTP do AI SDK. Pelo nome, para não depender do pacote só por isto. */
const API_CALL_ERROR = 'AI_APICallError'

export function providerFailureOf(error: unknown): ProviderFailure | undefined {
  const chain = causeChain(error)

  const call = chain.find((e) => e.name === API_CALL_ERROR)
  if (typeof call?.statusCode === 'number') return failureOfStatus(call.statusCode)

  if (chain.some(isTimeout)) return { code: 'timeout' }
  if (call !== undefined || chain.some(isNetworkError)) return { code: 'unreachable' }
  return undefined
}

function failureOfStatus(httpStatus: number): ProviderFailure | undefined {
  if (httpStatus === 401 || httpStatus === 403) return { code: 'key-rejected', httpStatus }
  if (httpStatus === 404) return { code: 'model-unavailable', httpStatus }
  if (httpStatus === 408 || httpStatus === 504) return { code: 'timeout', httpStatus }
  if (httpStatus === 402 || httpStatus === 429) return { code: 'rate-limited', httpStatus }
  /* Abaixo de 400 só chega aqui quando o corpo não era uma resposta válida. */
  if (httpStatus >= 500 || httpStatus < 400) return { code: 'unavailable', httpStatus }
  return undefined
}

function isTimeout(error: ErrorLike): boolean {
  return TIMEOUT_NAMES.test(String(error.name)) || TIMEOUT_CODES.test(String(error.code))
}

function isNetworkError(error: ErrorLike): boolean {
  return NETWORK_CODES.test(String(error.code))
}

export function causeChain(error: unknown): readonly ErrorLike[] {
  const chain: ErrorLike[] = []
  let current = error
  while (typeof current === 'object' && current !== null && !chain.includes(current)) {
    chain.push(current)
    current = (current as ErrorLike).cause
  }
  return chain
}
