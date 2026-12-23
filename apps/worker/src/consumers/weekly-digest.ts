import { sendWeeklyDigest } from '@na-regua/core'
import type { ConsumerDeps, ResultadoDoJob } from './types.js'

/** O resumo da semana no canal do time — FR-012, NR-406. Falha de envio lanca, e a fila tenta de novo. */
export async function consumeWeeklyDigest({
  weeklyDigest,
  now,
}: Pick<ConsumerDeps, 'weeklyDigest' | 'now'>): Promise<ResultadoDoJob> {
  if (weeklyDigest === undefined) return { outcome: 'skipped' }
  if ('offReason' in weeklyDigest) {
    return { outcome: 'skipped', detalhes: { motivo: weeklyDigest.offReason } }
  }
  const { outcome, week } = await sendWeeklyDigest(weeklyDigest, now())
  return { outcome, detalhes: { week } }
}
