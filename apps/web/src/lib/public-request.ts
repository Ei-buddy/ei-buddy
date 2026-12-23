import type { NextRequest } from 'next/server'

/** O que toda rota publica do site confere antes de ler o corpo — NR-403, NR-413. */

/** O Caddy escreve o endereco de quem se conectou a ele por ultimo na lista. */
export const addressOf = (request: NextRequest): string =>
  request.headers.get('x-forwarded-for')?.split(',').at(-1)?.trim() ?? 'unknown'

/** Para de ler no teto: `content-length` pode faltar ou mentir. */
export async function readUpTo(
  request: NextRequest,
  maxBytes: number,
): Promise<string | undefined> {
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

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}
