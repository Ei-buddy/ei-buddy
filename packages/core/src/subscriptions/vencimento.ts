/**
 * O proximo vencimento da mensalidade — NR-261, RF-116.
 *
 * Num lugar so porque tres caminhos movem esta data: o aviso do provedor, a
 * tela com o QR aberto e a varredura. Cada um com a sua conta, a loja que
 * pagou pela tela ficava com o vencimento velho ate o aviso chegar.
 *
 * As funcoes sao idempotentes: o mesmo pagamento lido duas vezes, por caminhos
 * diferentes, da a mesma data.
 */

/**
 * Um mes depois de `data` (AAAA-MM-DD), no mesmo dia ou no ultimo do mes:
 * 31/01 vira 28/02 (ou 29), e nao 03/03.
 */
export function umMesDepois(data: string): string {
  const [ano, mes, dia] = data.split('-').map(Number) as [number, number, number]
  const ultimoDoMesSeguinte = new Date(Date.UTC(ano, mes + 1, 0)).getUTCDate()
  return new Date(Date.UTC(ano, mes, Math.min(dia, ultimoDoMesSeguinte))).toISOString().slice(0, 10)
}

/**
 * Pagou a fatura que vencia em `daFatura`: o proximo e um mes depois — e a
 * data nunca anda para TRAS. Quem ja pagou dezembro e quita novembro depois
 * continua com o vencimento em janeiro.
 */
export function vencimentoDepoisDePagar(atual: string | null, daFatura: string): string {
  const seguinte = umMesDepois(daFatura)
  return atual !== null && atual > seguinte ? atual : seguinte
}

/**
 * A fatura que vencia em `daFatura` nao foi paga. Quem JA estava devendo
 * continua contando da divida mais antiga: senao cada mensalidade vencida
 * recomecaria a tolerancia, e quem mais deve seria quem nunca e bloqueado.
 */
export function vencimentoDepoisDeAtrasar(
  atual: string | null,
  daFatura: string,
  jaDevia: boolean,
): string {
  return jaDevia && atual !== null && atual < daFatura ? atual : daFatura
}
