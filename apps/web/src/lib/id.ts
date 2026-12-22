/**
 * Um UUID novo, tambem fora de `https` — NR-279.
 *
 * `crypto.randomUUID` so existe em contexto seguro, e o ambiente de dev atende
 * em `http://`: la, fechar uma venda quebrava antes de falar com o servidor.
 * `getRandomValues` existe nos dois.
 */
export function novoId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()

  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x40
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80
  const h = [...b].map((n) => n.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}
