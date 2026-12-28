/**
 * A api falsa, na borda da rede: troca o `fetch` por uma tabela de rotas.
 *
 * Tudo acima dele (cliente HTTP, mensagens, conversao de centavos) e o codigo de
 * verdade do app.
 */
export type ApiCall = {
  readonly route: string
  readonly query: URLSearchParams
  readonly body: unknown
  readonly headers: Readonly<Record<string, string>>
}

type Reply =
  { readonly status: number; readonly body: unknown; readonly isUnreadable?: true } | 'offline'
/* Promessa: a resposta fica presa ate o teste soltar, como numa rede lenta. */
type Handler = Reply | ((call: ApiCall) => Reply | Promise<Reply>)

/** O servidor atendeu, e a resposta se cortou no caminho. */
export const unreadable = (status: number): Reply => ({ status, body: null, isUnreadable: true })

export const reply = (body: unknown, status = 200): Reply => ({ status, body })

/** A recusa como a api manda: a frase em portugues ja vem pronta para a tela. */
export const refusal = (message: string, status = 422, code = 'REFUSED'): Reply =>
  reply({ error: { code, message }, requestId: 'req-test' }, status)

/** O sinal do balcao caiu. */
export const offline: Reply = 'offline'

/** O app desistiu de esperar: o `fetch` de verdade tambem termina em erro. */
const givenUp = (signal: RequestInit['signal']) =>
  new Promise<'offline'>((resolve) =>
    signal?.addEventListener('abort', () => resolve('offline'), { once: true }),
  )

const realFetch = globalThis.fetch

class FakeApi {
  private routes = new Map<string, Handler>()
  private calls: ApiCall[] = []
  private unexpected: string[] = []

  /** `route` e "METODO /caminho", sem a query. Declarar de novo troca a resposta. */
  on(route: string, handler: Handler): void {
    this.routes.set(route, handler)
  }

  serve(routes: Readonly<Record<string, Handler>>): void {
    for (const [route, handler] of Object.entries(routes)) this.on(route, handler)
  }

  callsTo(route: string): ApiCall[] {
    return this.calls.filter((call) => call.route === route)
  }

  install(): void {
    this.routes = new Map()
    this.calls = []
    this.unexpected = []
    globalThis.fetch = (async (url: string, init: RequestInit = {}) =>
      this.answer(url, init)) as typeof fetch
  }

  restore(): void {
    globalThis.fetch = realFetch
  }

  assertNoUnexpectedCalls(): void {
    expect(this.unexpected).toEqual([])
  }

  private async answer(url: string, init: RequestInit) {
    const { pathname, searchParams } = new URL(url)
    const route = `${init.method ?? 'GET'} ${pathname}`
    const call: ApiCall = {
      route,
      query: searchParams,
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
      headers: (init.headers ?? {}) as Record<string, string>,
    }
    this.calls.push(call)

    const handler = this.routes.get(route)
    if (handler === undefined) this.unexpected.push(route)
    const answered =
      typeof handler === 'function' ? handler(call) : (handler ?? refusal(route, 404))
    const result = await Promise.race([answered, givenUp(init.signal)])

    if (result === 'offline') throw new TypeError('Network request failed')
    return {
      ok: result.status < 300,
      status: result.status,
      json: async () => {
        if (result.isUnreadable) throw new SyntaxError('Unexpected end of JSON input')
        return result.body
      },
    }
  }
}

export const fakeApi = new FakeApi()
