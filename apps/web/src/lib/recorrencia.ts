/**
 * Conta que se repete — RF-057, RF-058, NR-280. Regras de TELA: o servidor gera
 * as ocorrencias, mantem o dia de vencimento e decide o que sai ao encerrar.
 *
 * Copia do app (`apps/mobile/src/lib/recorrencia.ts`); o teste de cada lado e o
 * mesmo.
 */

export type Frequencia = 'weekly' | 'monthly'

export const OPCOES_DE_REPETICAO: readonly { valor: '' | Frequencia; rotulo: string }[] = [
  { valor: '', rotulo: 'Não repete' },
  { valor: 'monthly', rotulo: 'Todo mês' },
  { valor: 'weekly', rotulo: 'Toda semana' },
]

/** O teto e o do contrato (`recurrenceInputSchema`). */
export const MINIMO_DE_VEZES = 2
export const MAXIMO_DE_VEZES = 120

/** "12" -> 12. `null` para o que nao da para repetir. */
export function vezesDoTexto(texto: string): number | null {
  const limpo = texto.trim()
  if (!/^\d+$/.test(limpo)) return null
  const n = Number(limpo)
  return n >= MINIMO_DE_VEZES && n <= MAXIMO_DE_VEZES ? n : null
}

export type OcorrenciaDaSerie = {
  readonly recurrenceId: string
  readonly numero: number
  readonly total: number
}

/** A posicao na serie, ou `null` na conta avulsa. */
export function ocorrenciaDe(c: {
  readonly recurrenceId?: string | null
  readonly occurrenceNumber?: number | null
  readonly occurrenceCount?: number | null
}): OcorrenciaDaSerie | null {
  if (!c.recurrenceId || c.occurrenceNumber == null || c.occurrenceCount == null) return null
  return { recurrenceId: c.recurrenceId, numero: c.occurrenceNumber, total: c.occurrenceCount }
}

/** O que aconteceu ao encerrar, com os dois numeros: so "pronto" pareceria que a serie inteira sumiu. */
export function resumoDoEncerramento(r: {
  readonly cancelled: number
  readonly kept: number
}): string {
  const sairam =
    r.cancelled === 1 ? '1 conta futura cancelada' : `${r.cancelled} contas futuras canceladas`
  if (r.kept === 0) return `Recorrência encerrada: ${sairam}.`
  return `Recorrência encerrada: ${sairam}, ${r.kept === 1 ? '1 mantida' : `${r.kept} mantidas`}.`
}
