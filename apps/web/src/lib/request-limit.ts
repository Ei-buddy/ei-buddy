/**
 * Quantos pedidos por minuto uma rota publica aceita — NR-303.
 *
 * Em memoria e por processo: e um freio contra enxurrada, e nao uma conta exata.
 * O IP serve so de chave aqui dentro, e some quando o minuto vira.
 */

const MINUTE_MS = 60_000

export type RequestLimit = {
  readonly perAddress: number
  /** Teto da rota inteira. Tambem e o que limita o tamanho do mapa. */
  readonly total: number
}

export function createRequestLimit(limit: RequestLimit): (address: string, now: number) => boolean {
  let windowStart = 0
  let total = 0
  const byAddress = new Map<string, number>()

  return (address, now) => {
    if (now - windowStart >= MINUTE_MS) {
      windowStart = now
      total = 0
      byAddress.clear()
    }
    const count = (byAddress.get(address) ?? 0) + 1
    if (count > limit.perAddress || total >= limit.total) return false
    byAddress.set(address, count)
    total += 1
    return true
  }
}
