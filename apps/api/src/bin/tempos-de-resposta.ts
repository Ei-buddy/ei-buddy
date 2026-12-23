import { readResponseTimes } from '@na-regua/observability/node'
import { getRedis, shutdown } from '../composition.js'

/**
 * O p95 de cada rota, provedor, fila e do Buddy, para o time ler — FR-006, NR-407.
 *
 *   pnpm --filter @na-regua/api tempos-de-resposta        (ultimos 7 dias)
 *   pnpm --filter @na-regua/api tempos-de-resposta 30
 *
 * No servidor: docker exec naregua-api ./node_modules/.bin/tsx src/bin/tempos-de-resposta.ts
 */
const DAY_MS = 24 * 60 * 60_000
const DEFAULT_DAYS = 7
/** O que o Redis guarda. */
const MAX_DAYS = 35

const requested = Number(process.argv[2] ?? DEFAULT_DAYS)
const days =
  Number.isInteger(requested) && requested > 0 ? Math.min(requested, MAX_DAYS) : DEFAULT_DAYS

const STATUS = { within: 'dentro', over: 'FORA DA META', no_target: 'sem meta' } as const
const inMs = (ms: number): string => (Number.isFinite(ms) ? `até ${ms} ms` : 'acima de 60000 ms')

const now = Date.now()
const reading = await readResponseTimes(getRedis(), {
  from: new Date(now - days * DAY_MS),
  to: new Date(now),
})
if (reading.status === 'no_data') {
  console.info(reading.reason === 'empty' ? 'Nenhuma medida no período.' : 'Sem dado: Redis fora.')
} else {
  console.info(`Últimos ${days} dias, com medida em ${reading.measuredHours} horas.`)
  console.table(
    reading.times.map(({ kind, name, count, p95Ms, target, status }) => ({
      tipo: kind,
      nome: name,
      respostas: count,
      p95: inMs(p95Ms),
      meta: target === undefined ? '' : `${target.p95Ms} ms (${target.requirement})`,
      situação: STATUS[status],
    })),
  )
}
await shutdown()
