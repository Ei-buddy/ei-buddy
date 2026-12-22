/**
 * `AAAA-MM-DD` do instante, no fuso dado.
 *
 * `toISOString().slice(0, 10)` e o dia em UTC: as 22h em Brasilia ja e o dia
 * seguinte, e um orcamento valido ate hoje apareceria vencido a noite.
 */
export function diaNoFuso(instante: Date, timeZone: string): string {
  /* `en-CA` escreve AAAA-MM-DD. */
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instante)
}

/**
 * O dia de hoje para a LOJA, e nao para o servidor — NR-262, NR-276.
 *
 * Vencimento, baixa e prazo sao dias de calendario. Em UTC, entre 21h e
 * meia-noite de Brasilia ja e "amanha": a conta que vence hoje aparecia vencida,
 * a venda a vista entrava com a data do dia seguinte, e a mensalidade seria
 * cobrada um dia antes do combinado.
 *
 * O fuso e o de Brasilia para todas as lojas: ainda nao ha fuso por empresa.
 */
export const hojeDaLoja = (agora: Date, fuso = 'America/Sao_Paulo'): string =>
  diaNoFuso(agora, fuso)
