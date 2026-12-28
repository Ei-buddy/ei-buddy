import type { WeeklyDigestLog } from '@na-regua/core'
import type { Redis } from 'ioredis'

/** A memoria do resumo que ja saiu, no Redis: vale entre workers e reinicios — NR-406. */

const KEY_PREFIX = 'weekly-digest:'
const SENDING = 'sending'
const SENT = 'sent'

/** Cobre com folga o envio inteiro: `send` do Discord responde em ate 2 minutos. */
export const RESERVATION_MS = 3 * 60_000
/** A semana so volta a ser perguntada enquanto e a ultima; o resto e folga. */
const REMEMBERED_MS = 60 * 24 * 60 * 60_000

export function createWeeklyDigestLog(
  redis: Pick<Redis, 'get' | 'set' | 'del'>,
  reservationMs = RESERVATION_MS,
): WeeklyDigestLog {
  const keyOf = (week: string): string => `${KEY_PREFIX}${week}`
  return {
    wasSent: async (week) => (await redis.get(keyOf(week))) === SENT,
    reserve: async (week) => {
      const reserved = await redis.set(keyOf(week), SENDING, 'PX', reservationMs, 'NX')
      if (reserved !== null) return 'reserved'
      return (await redis.get(keyOf(week))) === SENT ? 'already_sent' : 'in_progress'
    },
    confirm: async (week) => {
      await redis.set(keyOf(week), SENT, 'PX', REMEMBERED_MS)
    },
    release: async (week) => {
      await redis.del(keyOf(week))
    },
  }
}
