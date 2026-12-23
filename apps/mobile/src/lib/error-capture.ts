import {
  createClientErrorReporter,
  type ClientIds,
  type ErrorEvent,
} from '@na-regua/observability/client'
import { WEB_URL } from './web-url'

/**
 * O erro que acontece no aparelho, a caminho do Sentry — spec 014, NR-403.
 *
 * Vai para o NOSSO servidor, o mesmo caminho do site, que confere e repassa. O
 * Sentry nao ve o IP do aparelho, e o app nao carrega a chave dele.
 *
 * Nada vai para o disco. Sem internet o erro espera em memoria, com teto, e so
 * segue depois que a api respondeu de novo: a venda passa na frente.
 */

/** O commit do pacote. Sem ele (no desenvolvimento) nada e enviado. */
export const RELEASE = process.env.EXPO_PUBLIC_RELEASE || undefined

const SEND_TIMEOUT_MS = 10_000
/** Quanto o app espera o ultimo erro sair antes de fechar. */
const LAST_WORDS_MS = 1_500

let ids: ClientIds = {}
let currentScreen: string | undefined

async function deliver(event: ErrorEvent): Promise<void> {
  if (RELEASE === undefined) return
  const timeout = new AbortController()
  const timer = setTimeout(() => timeout.abort(), SEND_TIMEOUT_MS)
  try {
    await fetch(`${WEB_URL}/api/erros`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(event),
      signal: timeout.signal,
    })
  } finally {
    clearTimeout(timer)
  }
}

const reporter = createClientErrorReporter({
  service: 'mobile',
  release: RELEASE,
  route: () => currentScreen,
  ids: () => ids,
  deliver,
})

/** De quem e a sessao aberta, so pelos numeros internos. Vazio = ninguem. */
export function identifySession(session: ClientIds): void {
  ids = session
}

/**
 * A tela aberta, como ROTA MODELO. Recebe as pastas do expo-router
 * (`['(app)', 'vendas', '[id]']`), que nunca trazem o valor do parametro.
 */
export function setCurrentScreen(segments: readonly string[]): void {
  const names = segments
    .filter((segment) => !/^\(.*\)$/.test(segment))
    .map((segment) => segment.replace(/^\[(?:\.{3})?(.+)\]$/, ':$1'))
  currentScreen = `/${names.join('/')}`
}

/** A rota modelo da tela aberta, para quem registra o uso dela — NR-414. */
export const currentScreenName = (): string | undefined => currentScreen

/**
 * O ponto unico de captura de uma tela que quebrou. Devolve o codigo do erro,
 * que e o id dele no Sentry. Chamar de novo com o mesmo erro devolve o mesmo
 * codigo, entao pode ficar dentro do `render` da tela de erro (NR-404).
 */
export const captureScreenError = (error: unknown): string => reporter.capture(error)

/** O que a tela de erro sabe do erro: o codigo e a rota modelo de onde ele foi. */
export type ScreenFailure = { readonly code: string; readonly screen: string | undefined }

/**
 * `captureScreenError` para a tela de erro. A tela vai junto, e nao se pergunta
 * depois: assim que a de erro toma o lugar do menu, o expo-router so enxerga `/`.
 */
export const captureScreenFailure = (error: unknown): ScreenFailure => ({
  code: captureScreenError(error),
  screen: currentScreen,
})

/** Para quando o app vai fechar: envia como fatal e espera um instante. */
export async function captureLastError(error: unknown): Promise<void> {
  if (RELEASE === undefined) return
  reporter.capture(error, { isFatal: true })
  await reporter.flush(LAST_WORDS_MS)
}

/** A api respondeu: ha rede, e o que era da lojista ja passou. */
export function noteApiResponse(status: number, requestId: unknown): void {
  if (status >= 500) reporter.noteFailedRequest(requestId)
  void reporter.retryPending()
}

type ErrorHandler = (error: unknown, isFatal?: boolean) => void
type Runtime = {
  readonly ErrorUtils?: {
    getGlobalHandler: () => ErrorHandler | undefined
    setGlobalHandler: (handler: ErrorHandler) => void
  }
  readonly HermesInternal?: {
    enablePromiseRejectionTracker?: (options: {
      allRejections: boolean
      onUnhandled: (id: number, error: unknown) => void
    }) => void
  }
}

/**
 * Liga a captura do que ninguem tratou. O tratamento do React Native continua
 * sendo chamado: o app fecha como fechava, so que depois de avisar.
 */
export function startErrorCapture(): void {
  if (RELEASE === undefined) return
  const { ErrorUtils: errorUtils, HermesInternal: hermes } = globalThis as unknown as Runtime

  const previous = errorUtils?.getGlobalHandler()
  errorUtils?.setGlobalHandler((error, isFatal) => {
    if (isFatal !== true) {
      reporter.capture(error)
      previous?.(error, isFatal)
      return
    }
    void captureLastError(error).then(() => previous?.(error, isFatal))
  })

  /* O React Native so acompanha promessa rejeitada em desenvolvimento. */
  hermes?.enablePromiseRejectionTracker?.({
    allRejections: true,
    onUnhandled: (_id, error) => void reporter.capture(error),
  })
}
