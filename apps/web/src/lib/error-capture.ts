import {
  createClientErrorReporter,
  isForeignError,
  type ErrorEvent,
} from '@na-regua/observability/client'
import { routeModelOf } from './route-model'

/**
 * O erro que acontece no navegador, a caminho do Sentry — spec 014, NR-403.
 *
 * Vai para o NOSSO servidor (`/api/erros`), que confere e repassa. O navegador
 * nao conhece a chave do Sentry nem fala com ele, entao ele nao ve o IP de quem
 * usa. Nada fica guardado no aparelho: sem rede, o erro espera em memoria.
 */

export const ERRORS_PATH = '/api/erros'

/** O que so o servidor sabe na hora: a mesma imagem serve mais de um ambiente. */
export type ErrorSettings = { readonly enabled: boolean; readonly release: string | null }

let settings: ErrorSettings | undefined

async function readSettings(): Promise<ErrorSettings> {
  if (settings !== undefined) return settings
  const response = await fetch(ERRORS_PATH, { credentials: 'omit' })
  settings = response.ok
    ? ((await response.json()) as ErrorSettings)
    : { enabled: false, release: null }
  return settings
}

/** A versao no ar, ou `undefined` quando ninguem a informou. Nunca rejeita. */
export async function currentRelease(): Promise<string | undefined> {
  const { release } = await readSettings().catch(() => ({ release: null }))
  return release ?? undefined
}

async function deliver(event: ErrorEvent): Promise<void> {
  const { enabled, release } = await readSettings()
  if (!enabled) return
  await fetch(ERRORS_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(release === null ? event : { ...event, release }),
    /* O cookie de sessao vai ate o NOSSO servidor, que tira dele a empresa e o
       usuario. A pagina nao os informa. */
    credentials: 'same-origin',
    /* A tela que quebrou costuma ser recarregada logo em seguida. */
    keepalive: true,
  })
}

/** O endereco que a tela de erro informou, enquanto o erro dela e montado. */
let brokenPathname: string | null = null

function currentRoute(): string | undefined {
  if (brokenPathname !== null) return routeModelOf(brokenPathname)
  return typeof location === 'undefined' ? undefined : routeModelOf(location.pathname)
}

const reporter = createClientErrorReporter({
  service: 'web',
  route: currentRoute,
  deliver,
})

/**
 * O ponto unico de captura de uma tela que quebrou. Devolve o codigo do erro,
 * que e o id dele no Sentry. Chamar de novo com o mesmo erro devolve o mesmo
 * codigo, entao pode ficar dentro do `render` da tela de erro (NR-404).
 *
 * Quem chama no `render` passa o `usePathname()`: na troca de tela, o Next so
 * muda o `location` depois de desenhar, e o erro iria com o nome da anterior.
 */
export function captureScreenError(error: unknown, pathname: string | null = null): string {
  brokenPathname = pathname
  const code = reporter.capture(error)
  brokenPathname = null
  return code
}

/** A api respondeu 5xx: o `requestId` dela liga a tela ao log do servidor. */
export const noteFailedRequest = (requestId: unknown): void => reporter.noteFailedRequest(requestId)

/** Pedido cancelado por troca de tela nao e falha. */
const isCancelled = (error: unknown): boolean =>
  error instanceof DOMException && error.name === 'AbortError'

function captureUnhandled(error: unknown): void {
  /* Sem erro junto e aviso do navegador (`ResizeObserver`, script de fora). */
  if (error === undefined || error === null) return
  if (isCancelled(error) || isForeignError(error)) return
  reporter.capture(error)
}

/** Liga a captura. Uma vez, antes de a pagina comecar (`instrumentation-client`). */
export function startErrorCapture(): void {
  window.addEventListener('error', (event) => captureUnhandled(event.error))
  window.addEventListener('unhandledrejection', (event) => captureUnhandled(event.reason))
  window.addEventListener('online', () => void reporter.retryPending())
  /* Lida na carga, e nao no primeiro erro: a aba passa dias aberta, e ate la o
     servidor ja e de outra versao. Se falhar, a leitura se repete no envio. */
  window.addEventListener('load', () => void readSettings().catch(() => undefined))
}
