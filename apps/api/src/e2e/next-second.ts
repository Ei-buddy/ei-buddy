/**
 * Espera o proximo segundo: a pessoa le a proposta e so entao responde.
 *
 * O carimbo da Meta vem em segundos. Um "pode" no mesmo segundo da entrega pode
 * ter sido escrito antes dela, e por isso nao grava — NR-427.
 */
export function nextSecond(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 1_005 - (Date.now() % 1_000)))
}
