import { diasNoMes, somarDias } from '@na-regua/domain'
import { AppError } from '../app-error.js'

/** Tudo aqui e dia de calendario no fuso da loja, `AAAA-MM-DD`. */
export type MonthPeriod = {
  readonly month: string
  readonly from: string
  /** O ultimo dia contado: hoje, no mes corrente. */
  readonly to: string
  readonly isPartial: boolean
  /** Todo dia ANTERIOR a este ja terminou. */
  readonly openDay: string
}

export type Week = { readonly from: string; readonly to: string }

const DAYS_IN_WEEK = 7

export function resolveMonthPeriod(month: string | undefined, today: string): MonthPeriod {
  const chosen = month ?? today.slice(0, 7)
  const from = `${chosen}-01`
  if (from > today) throw AppError.validation('Este mês ainda não começou.')

  const [year, monthNumber] = chosen.split('-').map(Number) as [number, number]
  const lastDay = `${chosen}-${String(diasNoMes(year, monthNumber)).padStart(2, '0')}`
  const isPartial = today <= lastDay
  return {
    month: chosen,
    from,
    to: isPartial ? today : lastDay,
    isPartial,
    openDay: isPartial ? today : somarDias(lastDay, 1),
  }
}

/** 0 = segunda-feira, 6 = domingo. */
export const weekdayFromMonday = (day: string): number =>
  (new Date(`${day}T00:00:00.000Z`).getUTCDay() + 6) % DAYS_IN_WEEK

/**
 * As semanas de segunda a domingo que TERMINAM no periodo e ja fecharam.
 *
 * A semana em curso fica de fora: na terca ela tem dois dias de venda e
 * derrubaria a media. A que atravessa a virada pertence ao mes do domingo, para
 * nenhuma contar duas vezes.
 */
export function completeWeeksOf(period: MonthPeriod): readonly Week[] {
  const weeks: Week[] = []
  let sunday = somarDias(period.from, DAYS_IN_WEEK - 1 - weekdayFromMonday(period.from))
  while (sunday <= period.to && sunday < period.openDay) {
    weeks.push({ from: somarDias(sunday, 1 - DAYS_IN_WEEK), to: sunday })
    sunday = somarDias(sunday, DAYS_IN_WEEK)
  }
  return weeks
}
