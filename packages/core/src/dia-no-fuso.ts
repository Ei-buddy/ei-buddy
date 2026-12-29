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
 * O instante em que um dia comeca no fuso dado — NR-438.
 *
 * `new Date('AAAA-MM-DDT00:00:00Z')` e a meia-noite de Londres. Com ela, o
 * compromisso das 22h em Brasilia caia na agenda do dia seguinte.
 */
export function inicioDoDia(dia: string, timeZone: string): Date {
  const meiaNoiteUtc = Date.parse(`${dia}T00:00:00.000Z`)
  /* Duas voltas: no dia em que o horario de verao muda, a diferenca lida na
     primeira pode ser a de antes da mudanca. */
  const primeira = meiaNoiteUtc - diferencaDoUtc(new Date(meiaNoiteUtc), timeZone)
  return new Date(meiaNoiteUtc - diferencaDoUtc(new Date(primeira), timeZone))
}

/** Quanto o relogio do fuso esta a frente do UTC, em milissegundos. */
function diferencaDoUtc(instante: Date, timeZone: string): number {
  const partes = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    })
      .formatToParts(instante)
      .map(({ type, value }) => [type, Number(value)]),
  ) as Record<'year' | 'month' | 'day' | 'hour' | 'minute' | 'second', number>
  const relogio = Date.UTC(
    partes.year,
    partes.month - 1,
    partes.day,
    partes.hour,
    partes.minute,
    partes.second,
  )
  return relogio - Math.floor(instante.getTime() / 1000) * 1000
}

/**
 * De quando a quando vai um intervalo de dias da LOJA, com os dois extremos
 * dentro. O fuso e o de `hojeDaLoja`, pelo mesmo motivo.
 */
export function intervaloDeDias(
  de: string,
  ate: string,
  fuso = 'America/Sao_Paulo',
): { readonly from: Date; readonly to: Date } {
  const seguinte = new Date(Date.parse(`${ate}T00:00:00.000Z`) + 86_400_000)
    .toISOString()
    .slice(0, 10)
  return {
    from: inicioDoDia(de, fuso),
    to: new Date(inicioDoDia(seguinte, fuso).getTime() - 1),
  }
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
