/**
 * Quando a sessao venceu no meio do uso — TRI-014.
 *
 * O 401 sozinho nao basta: o Super Admin sem loja escolhida tambem recebe 401 em rota de
 * loja, com a sessao valida. Por isso o 401 so dispara uma pergunta a `/api/session`, e e
 * ela que decide.
 */
type Listener = () => void

const listeners = new Set<Listener>()
let checking = false

export function onSessionExpired(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

async function sessionIsGone(): Promise<boolean> {
  try {
    const response = await fetch('/api/session', { credentials: 'same-origin' })
    return response.status === 401
  } catch {
    /* Sem internet nao da para afirmar que a sessao acabou. */
    return false
  }
}

/** Varias chamadas falham juntas ao abrir uma tela: a pergunta sai uma vez so. */
export function noteUnauthorized(): void {
  if (checking || listeners.size === 0) return
  checking = true
  void sessionIsGone().then((gone) => {
    checking = false
    if (gone) for (const listener of listeners) listener()
  })
}
