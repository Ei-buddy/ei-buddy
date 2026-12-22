/**
 * O dia de hoje para a LOJA, e nao para o servidor — NR-262.
 *
 * O prazo da mensalidade e um dia de calendario. Em UTC, entre 21h e
 * meia-noite de Brasilia ja e "amanha", e a loja seria restringida um dia
 * antes do combinado — ou leria "acaba hoje" na vespera.
 */
export function hojeDaLoja(agora: Date, fuso = 'America/Sao_Paulo'): string {
  /* `en-CA` escreve AAAA-MM-DD. */
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: fuso,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(agora)
}
