import type {
  NoData,
  TeamMessenger,
  WeeklyDigestLog,
  WeeklyDigestSources,
} from '../ports/weekly-digest.js'
import { previousWeek, type DigestWeek } from './digest-week.js'
import { readUsageDigest, type UsageDigestDeps } from './usage-digest.js'
import { weeklyDigestText, type DigestOrigin } from './weekly-digest-text.js'

/** O exemplo da spec: parada ha 3 dias ja da para ligar para ela (Historia 4). */
export const MIN_DAYS_STALLED = 3

/** Um banco que aceita a conexao e nao responde nao pode segurar o resumo. */
const SOURCE_TIMEOUT_MS = 60_000

export type WeeklyDigestContentDeps = {
  readonly sources: WeeklyDigestSources
  /** Ausente = processo sem banco: custo e lojas saem como "sem dado". */
  readonly usage: Omit<UsageDigestDeps, 'timeZone'> | undefined
  readonly timeZone: string
  readonly origin: DigestOrigin
  readonly onSourceFailure: (source: string, error: unknown) => void
  /** So para teste. */
  readonly sourceTimeoutMs?: number
}

export type SendWeeklyDigestDeps = WeeklyDigestContentDeps & {
  readonly channel: TeamMessenger
  readonly digestLog: WeeklyDigestLog
}

/** Lancado para a fila tentar de novo. A mensagem nao leva o endereco do canal. */
export class WeeklyDigestNotSentError extends Error {
  constructor(reason: string) {
    super(`O resumo da semana nao saiu: ${reason}`)
    this.name = 'WeeklyDigestNotSentError'
  }
}

/** Uma fonte que falha ou demora vira "sem dado", e as outras seguem. */
async function readSource<T extends { readonly status: string }>(
  deps: WeeklyDigestContentDeps,
  name: string,
  read: () => Promise<T | NoData>,
): Promise<T | NoData> {
  const timeoutMs = deps.sourceTimeoutMs ?? SOURCE_TIMEOUT_MS
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`sem resposta em ${timeoutMs} ms`)), timeoutMs)
  })
  try {
    return await Promise.race([read(), deadline])
  } catch (error) {
    deps.onSourceFailure(name, error)
    return { status: 'no_data', reason: 'unavailable' }
  } finally {
    clearTimeout(timer)
  }
}

/** O resumo da ultima semana completa, pronto para ler. Nao envia nada. */
export async function composeWeeklyDigest(
  deps: WeeklyDigestContentDeps,
  now: Date,
): Promise<{ readonly week: DigestWeek; readonly text: string }> {
  const { sources, usage, timeZone } = deps
  const week = previousWeek(now, timeZone)
  const [incidents, responseTimes, usageDigest] = await Promise.all([
    readSource(deps, 'incidents', () => sources.incidents(week.interval)),
    readSource(deps, 'response_times', () => sources.responseTimes(week.interval)),
    readSource(deps, 'usage', async () => {
      if (usage === undefined) return { status: 'no_data', reason: 'unavailable' }
      const period = { from: week.monday, to: week.sunday, minDaysStalled: MIN_DAYS_STALLED }
      const digest = await readUsageDigest({ ...usage, timeZone }, period, now)
      return { status: 'ok' as const, ...digest }
    }),
  ])
  const content = { week, incidents, responseTimes, usage: usageDigest }
  return { week, text: weeklyDigestText(content, deps.origin, MIN_DAYS_STALLED) }
}

/**
 * O resumo da semana no canal do time — FR-012, NR-406.
 *
 * Uma vez por semana, com qualquer numero de workers e de reinicios. Entre
 * repetir e perder, repete: se o processo morre depois de o canal aceitar e
 * antes de `confirm`, a proxima tentativa manda de novo. O silencio e o sinal de
 * que o resumo quebrou, e por isso nao pode ser um resultado normal.
 */
export async function sendWeeklyDigest(
  deps: SendWeeklyDigestDeps,
  now: Date,
): Promise<{ readonly outcome: 'sent' | 'already_sent'; readonly week: string }> {
  const { channel, digestLog, timeZone } = deps
  const { monday } = previousWeek(now, timeZone)
  if (await digestLog.wasSent(monday)) return { outcome: 'already_sent', week: monday }

  const { text } = await composeWeeklyDigest(deps, now)
  const turn = await digestLog.reserve(monday)
  if (turn === 'already_sent') return { outcome: 'already_sent', week: monday }
  /* Quem esta enviando pode morrer: so desiste quem viu o envio confirmado. */
  if (turn === 'in_progress') throw new WeeklyDigestNotSentError('outro envio em andamento')

  const delivery = await channel.send(text)
  if (delivery.status === 'failed') {
    await digestLog.release(monday)
    throw new WeeklyDigestNotSentError(delivery.reason)
  }
  await digestLog.confirm(monday)
  return { outcome: 'sent', week: monday }
}
