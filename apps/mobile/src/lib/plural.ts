/**
 * "1 título", "3 títulos" — NR-312. O "título(s)" era economia de quem escreve,
 * paga por quem le.
 *
 * Zero vai no plural ("0 títulos"), que e como se fala. O site tem a copia igual.
 */
export const plural = (n: number, um: string, muitos: string = `${um}s`): string =>
  n === 1 ? um : muitos

export const quantos = (n: number, um: string, muitos?: string): string =>
  `${n.toLocaleString('pt-BR')} ${plural(n, um, muitos)}`
