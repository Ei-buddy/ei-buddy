import { somarDias } from '@na-regua/domain'
import { diaNoFuso } from '../dia-no-fuso.js'
import type { Interval } from '../ports/weekly-digest.js'
import { weekdayFromMonday } from './metrics-period.js'

/** Segunda-feira, as 8h, no fuso do resumo — FR-012. */
const DIGEST_HOUR = 8
const DAYS_IN_WEEK = 7

export type DigestWeek = {
  /** De segunda a domingo, dias de calendario, os dois inclusive. */
  readonly monday: string
  readonly sunday: string
  /** Os mesmos dias em instantes: da 0h de segunda ate a 0h da segunda seguinte. */
  readonly interval: Interval
}

/** Quanto o relogio de `timeZone` esta adiantado em relacao ao UTC naquele instante. */
function offsetMs(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(at)
  const part = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((p) => p.type === type)?.value)
  const wallClock = Date.UTC(
    part('year'),
    part('month') - 1,
    part('day'),
    part('hour'),
    part('minute'),
    part('second'),
  )
  return wallClock - Math.floor(at.getTime() / 1_000) * 1_000
}

function startOfDay(day: string, timeZone: string): Date {
  const utcMidnight = new Date(`${day}T00:00:00.000Z`)
  return new Date(utcMidnight.getTime() - offsetMs(utcMidnight, timeZone))
}

/** A ultima semana de segunda a domingo que ja terminou. */
export function previousWeek(now: Date, timeZone: string): DigestWeek {
  const today = diaNoFuso(now, timeZone)
  const thisMonday = somarDias(today, -weekdayFromMonday(today))
  const monday = somarDias(thisMonday, -DAYS_IN_WEEK)
  return {
    monday,
    sunday: somarDias(thisMonday, -1),
    interval: { from: startOfDay(monday, timeZone), to: startOfDay(thisMonday, timeZone) },
  }
}

/**
 * E segunda-feira e ja passou das 8h: quem acabou de subir pode ter perdido a hora.
 *
 * So no proprio dia. Um worker que sobe na quinta nao manda o resumo atrasado
 * sozinho: quem quiser le-lo usa o comando manual.
 */
export function isDigestOverdue(now: Date, timeZone: string): boolean {
  const today = diaNoFuso(now, timeZone)
  const dueAt = startOfDay(today, timeZone).getTime() + DIGEST_HOUR * 60 * 60_000
  return weekdayFromMonday(today) === 0 && now.getTime() >= dueAt
}
