import { noteUnauthorized } from './session-expired'

/**
 * O `fetch` das telas do painel ate o BFF — TRI-014.
 *
 * Existe por uma linha: a resposta 401. Ela quase sempre e a sessao que venceu, e quem
 * descobre isso e a chamada que falhou, em qualquer tela. O resto da resposta segue
 * intacto para quem chamou.
 */
export async function bffFetch(path: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(path, init)
  if (response.status === 401) noteUnauthorized()
  return response
}
