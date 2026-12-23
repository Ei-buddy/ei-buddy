import { NextResponse, type NextRequest } from 'next/server'
import { errorSettings, relayClientEvent } from '@/lib/error-report-server'
import { createRequestLimit } from '@/lib/request-limit'
import { SESSION_COOKIE } from '@/lib/session'

/**
 * Por onde o erro do navegador e do app chega ao Sentry — spec 014, NR-403.
 *
 * Publica, porque a tela de login tambem quebra. Por isso: tamanho e taxa com
 * teto, destino fixo (o da configuracao do servidor), e so passa um evento que a
 * lista do que pode sair aceite. Do pedido original nada mais segue — nem
 * cabecalho, nem cookie, nem IP.
 */

/** O proprio servidor muda de resposta sem build: chave nova, ou portao aberto. */
export const dynamic = 'force-dynamic'

/** O maior evento real (5 causas, 30 quadros cada) passa com folga. */
const MAX_BYTES = 64 * 1024
const isWithinLimit = createRequestLimit({ perAddress: 20, total: 120 })

const refuse = (status: number): NextResponse => new NextResponse(null, { status })

/** O Caddy escreve o endereco de quem se conectou a ele por ultimo na lista. */
const addressOf = (request: NextRequest): string =>
  request.headers.get('x-forwarded-for')?.split(',').at(-1)?.trim() ?? 'unknown'

/** Para de ler no teto: `content-length` pode faltar ou mentir. */
async function readUpTo(request: NextRequest, maxBytes: number): Promise<string | undefined> {
  if (Number(request.headers.get('content-length') ?? 0) > maxBytes) return undefined
  const reader = request.body?.getReader()
  if (reader === undefined) return ''

  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return Buffer.concat(chunks).toString('utf8')
    size += value.byteLength
    if (size > maxBytes) {
      await reader.cancel()
      return undefined
    }
    chunks.push(value)
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** Se o envio esta ligado, e qual versao esta no ar. */
export function GET(): NextResponse {
  return NextResponse.json(errorSettings(), { headers: { 'cache-control': 'no-store' } })
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!errorSettings().enabled) return refuse(204)
  if (!isWithinLimit(addressOf(request), Date.now())) return refuse(429)

  const body = await readUpTo(request, MAX_BYTES)
  if (body === undefined) return refuse(413)

  const isOurs = await relayClientEvent(parseJson(body), request.cookies.get(SESSION_COOKIE)?.value)
  return refuse(isOurs ? 204 : 400)
}
