import 'server-only'
import { NextResponse, type NextRequest } from 'next/server'
import { chamarApi } from './api-server'
import { addressOf, parseJson, readUpTo } from './public-request'

/**
 * O evento de uso, do navegador para a api — spec 014, FR-026 e FR-027, NR-413.
 *
 * Quem confere o que pode entrar e a api. Aqui fica o que so o site ve: o endereco
 * de quem chama, para a taxa, e o tamanho.
 */

/** O mesmo teto da rota da api. */
const MAX_BYTES = 8 * 1024
/** Medir nao segura conexao: passou disso, o lote se perde. */
const TIMEOUT_MS = 3_000

const answer = (status: number): NextResponse => new NextResponse(null, { status })

type Relay = {
  readonly path: '/usage-events' | '/usage-events/anonymous'
  readonly isWithinLimit: (address: string, now: number) => boolean
  readonly token?: string | undefined
}

/** Responde 204 mesmo quando a api recusa: a pagina nao tem o que fazer com isso. */
export async function relayUsage(request: NextRequest, relay: Relay): Promise<NextResponse> {
  if (!relay.isWithinLimit(addressOf(request), Date.now())) return answer(429)

  const text = await readUpTo(request, MAX_BYTES)
  if (text === undefined) return answer(413)
  const body = parseJson(text)
  if (body === undefined) return answer(400)

  /* Resposta sem corpo ou cortada lanca. Aqui ninguem a le, e nao vale um erro no Sentry. */
  await chamarApi(relay.path, {
    method: 'POST',
    body,
    token: relay.token,
    timeoutMs: TIMEOUT_MS,
  }).catch(() => undefined)
  return answer(204)
}
