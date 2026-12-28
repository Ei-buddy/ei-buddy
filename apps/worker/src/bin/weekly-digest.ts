import { composeWeeklyDigest } from '@na-regua/core'
import { loadWorkerEnv } from '@na-regua/env'
import { Redis } from 'ioredis'
import { buildTeamChannel, buildWeeklyDigestContent } from '../composition.js'

/**
 * O resumo da semana passada, na mao — NR-406.
 *
 *   pnpm --filter @na-regua/worker resumo-da-semana            (so mostra)
 *   pnpm --filter @na-regua/worker resumo-da-semana --enviar   (manda ao Discord)
 *
 * No servidor: docker exec naregua-worker ./node_modules/.bin/tsx src/bin/weekly-digest.ts
 *
 * Nao conta como o resumo da semana: o de segunda-feira sai do mesmo jeito.
 */
const redis = new Redis(loadWorkerEnv().REDIS_URL, { maxRetriesPerRequest: 1 })
redis.on('error', () => undefined)

const { text } = await composeWeeklyDigest(buildWeeklyDigestContent(redis), new Date())
console.info(`${text}\n`)

async function send(): Promise<void> {
  const channel = buildTeamChannel()
  if ('offReason' in channel) {
    console.error(`Não enviado: ${channel.offReason}.`)
    process.exitCode = 1
    return
  }
  const delivery = await channel.send(`(Envio de teste, pedido à mão)\n${text}`)
  if (delivery.status === 'delivered') {
    console.info('Enviado ao Discord.')
    return
  }
  console.error(`Não enviado: ${delivery.reason}.`)
  process.exitCode = 1
}

if (process.argv.includes('--enviar')) await send()
/* As conexoes do banco e do Redis segurariam o processo aberto. */
process.exit()
