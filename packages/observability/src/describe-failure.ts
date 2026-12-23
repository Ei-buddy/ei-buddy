/**
 * O que se pode dizer de um erro sem repetir o que ele diz — RNF-034, FR-003.
 *
 * A mensagem de um erro e texto livre: "CPF 529... ja cadastrado", `Key
 * (email)=(maria@...)`, o corpo que o provedor devolveu. Nao ha como limpar isso
 * procurando o que esconder. Entao ela NUNCA sai. O que sai e montado aqui, a
 * partir de codigos conhecidos, e o texto completo continua no log, achado pelo
 * `requestId`.
 */

const OMITTED = 'Mensagem omitida: o texto completo está no log.'

/** As classes do SQLSTATE. A lista evita que um texto de 5 letras passe por codigo. */
const SQLSTATE_CLASSES = new Set(
  (
    '03 08 09 0A 0B 0F 0L 0P 0Z 20 21 22 23 24 25 26 27 28 2B 2D 2F 34 38 39 3B 3D 3F ' +
    '40 42 44 53 54 55 57 58 72 F0 HV P0 XX'
  ).split(' '),
)

const KNOWN_CODES = new Set([
  /* Rede e sistema (Node). */
  'EACCES',
  'EADDRINUSE',
  'EAI_AGAIN',
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'EEXIST',
  'EHOSTUNREACH',
  'EMFILE',
  'ENETUNREACH',
  'ENOENT',
  'ENOSPC',
  'ENOTFOUND',
  'EPERM',
  'EPIPE',
  'ETIMEDOUT',
  /* O driver do Postgres. */
  'CONNECT_TIMEOUT',
  'CONNECTION_CLOSED',
  'CONNECTION_DESTROYED',
  'CONNECTION_ENDED',
  /* `AppErrorCode`: erro esperado que escapou para onde nao era esperado. */
  'CONFLICT',
  'FORBIDDEN',
  'NOT_FOUND',
  'RATE_LIMITED',
  'UNAUTHORIZED',
  'VALIDATION_FAILED',
])

/** Codigo de biblioteca: o prefixo e dela, e o resto e constante no codigo dela. */
const LIBRARY_CODE = /^(ERR|FST|UND_ERR)_[A-Z_]{3,60}$/

/**
 * As mensagens do proprio motor de JavaScript. Sai o texto DAQUI, e nao o trecho
 * casado: `reading 'x'` traz o nome da chave, e chave pode ser dado.
 */
const ENGINE_MESSAGES: readonly (readonly [RegExp, string])[] = [
  [/^Cannot read propert(y|ies) of undefined/, 'Cannot read properties of undefined'],
  [/^Cannot read propert(y|ies) of null/, 'Cannot read properties of null'],
  [/^Cannot set propert(y|ies) of (undefined|null)/, 'Cannot set properties of undefined or null'],
  [/ is not a function$/, 'Value is not a function'],
  [/ is not iterable/, 'Value is not iterable'],
  [/ is not defined$/, 'Identifier is not defined'],
  [/^Cannot access .* before initialization$/, 'Identifier used before initialization'],
  [/^Maximum call stack size exceeded/, 'Maximum call stack size exceeded'],
  [/^Invalid time value$/, 'Invalid time value'],
  [/^fetch failed$/, 'fetch failed'],
  [
    /^Unexpected (token|end of JSON)|is not valid JSON$| in JSON at position \d|after JSON at|^JSON Parse error/,
    'Invalid JSON',
  ],
  [/^The operation was aborted/, 'The operation was aborted'],
  /* O mesmo erro, dito pelos outros motores: Safari, Firefox e o Hermes do app. */
  [/^Cannot read property .+ of undefined$/, 'Cannot read properties of undefined'],
  [/^Cannot read property .+ of null$/, 'Cannot read properties of null'],
  [/^(undefined|null) is not an object/, 'Value is undefined or null'],
  [/^can't access property /, 'Value is undefined or null'],
  [/ is (undefined|null)$/, 'Value is undefined or null'],
  [/^Property .+ doesn't exist$/, 'Identifier is not defined'],
  [
    /^(Failed to fetch|Load failed|Network request failed|NetworkError when attempting)/,
    'Network request failed',
  ],
  /* Aba aberta de antes de um deploy, ou rede que caiu no meio. */
  [/^(Failed to load chunk|Loading (CSS )?chunk) /, 'Failed to load chunk'],
]

/**
 * O React de producao manda so o numero do erro. O resto da mensagem e uma URL
 * com os argumentos, e um deles pode ser o texto que estava na tela.
 */
const REACT_ERROR = /^Minified React error #(\d{1,4});/

const CATALOG_NAME = /^[a-z][a-z0-9_]{0,62}$/

function property(error: object, name: string): unknown {
  return (error as Record<string, unknown>)[name]
}

function isSqlState(code: string): boolean {
  return /^[0-9A-Z]{5}$/.test(code) && SQLSTATE_CLASSES.has(code.slice(0, 2))
}

/**
 * Tabela, coluna e restricao vem do catalogo do banco: sao nomes do nosso
 * schema. O VALOR da linha fica em `detail`, `where` e `parameters`, que nao
 * sao lidos.
 */
function describeDatabaseError(error: object, code: string): string {
  const names = (['table_name', 'column_name', 'constraint_name'] as const)
    .map((key) => [key.replace('_name', ''), property(error, key)] as const)
    .filter(([, name]) => typeof name === 'string' && CATALOG_NAME.test(name))
    .map(([label, name]) => `${label}=${String(name)}`)
  return [`sqlstate=${code}`, ...names].join(' ')
}

const isHttpStatus = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= 100 && (value as number) <= 599

/** `ErroDeIntegracao`: provedor e status. A resposta dele fica no log. */
function describeIntegrationError(error: object): string | undefined {
  const provider = property(error, 'provedor')
  if (typeof provider !== 'string' || !/^[a-z]{2,20}$/.test(provider)) return undefined
  const status = property(error, 'status')
  return `provider=${provider} status=${isHttpStatus(status) ? status : 'none'}`
}

/** O texto que vai no lugar da mensagem do erro. */
export function describeFailure(error: unknown): string {
  if (typeof error !== 'object' || error === null) return OMITTED

  const code = property(error, 'code')
  if (typeof code === 'string') {
    if (isSqlState(code)) return describeDatabaseError(error, code)
    if (KNOWN_CODES.has(code) || LIBRARY_CODE.test(code)) return `code=${code}`
  }

  const integration = describeIntegrationError(error)
  if (integration !== undefined) return integration

  /* `APICallError`, do modelo: 401 e chave recusada, 429 e limite, 500 e queda. */
  const statusCode = property(error, 'statusCode')
  if (isHttpStatus(statusCode)) return `code=HTTP_${statusCode}`

  const message = property(error, 'message')
  if (typeof message !== 'string') return OMITTED
  const reactCode = REACT_ERROR.exec(message)?.[1]
  if (reactCode !== undefined) return `React error #${reactCode}`
  return ENGINE_MESSAGES.find(([pattern]) => pattern.test(message))?.[1] ?? OMITTED
}

const CODES =
  /^(sqlstate|code|provider)=[A-Za-z0-9_]{1,63}( (table|column|constraint|status)=[a-z0-9_]{1,63})*$/

/** Se o texto e um dos que `describeFailure` escreve. */
export function isOurDescription(text: string): boolean {
  if (text === OMITTED || /^React error #\d{1,4}$/.test(text)) return true
  if (ENGINE_MESSAGES.some(([, ours]) => ours === text)) return true
  return CODES.test(text) && !/\d{6}/.test(text)
}

/** O empacotador encurta o nome das nossas classes (`t`, `ns`). Isso nao diz nada. */
const MIN_CLASS_NAME = 3

/**
 * O nome da CLASSE, e nao `error.name`: a classe e escrita no codigo, e `name` e
 * um campo que qualquer um preenche. Nome encurtado cai no da classe de cima.
 */
export function failureType(error: unknown): string {
  if (typeof error !== 'object' || error === null) return 'NonError'
  let prototype = Object.getPrototypeOf(error) as { constructor?: { name?: unknown } } | null
  while (prototype !== null) {
    const name = prototype.constructor?.name
    if (typeof name === 'string' && name.length >= MIN_CLASS_NAME) {
      return /^[A-Za-z_$][\w$]{0,60}$/.test(name) ? name : 'Error'
    }
    prototype = Object.getPrototypeOf(prototype) as typeof prototype
  }
  return 'Error'
}

const MAX_CAUSES = 5

/** O erro e as causas dele, de fora para dentro. */
export function causeChain(error: unknown): readonly unknown[] {
  const chain = [error]
  while (chain.length < MAX_CAUSES) {
    const last = chain.at(-1)
    const cause = typeof last === 'object' && last !== null ? property(last, 'cause') : undefined
    if (cause === undefined || cause === null || chain.includes(cause)) break
    chain.push(cause)
  }
  return chain
}
