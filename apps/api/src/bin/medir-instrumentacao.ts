import { Agent, get } from 'node:http'
import { createPerformanceMonitor, traced } from '@na-regua/observability/node'
import {
  createCapturingTransport,
  createFakeProvider,
  FAKE_DSN,
} from '@na-regua/observability/test-support'
import Fastify, { type FastifyInstance } from 'fastify'
import { Redis } from 'ioredis'
import { registerPerformance } from '../plugins/performance.js'

/**
 * Quanto medir custa a quem espera a resposta — SC-007, NR-407. Teto: 20 ms no p95.
 *
 *   REDIS_URL=redis://localhost:6379/3 pnpm --filter @na-regua/api medir:instrumentacao
 *
 * A mesma rota, com e sem medida, em rodadas alternadas para a maquina pesar igual
 * nos dois lados. A rota chama um caso de uso e um provedor local, por HTTP. Pior
 * caso: TODA requisicao vira traco, e nao uma em dez.
 *
 * Fica fora da CI: tempo em maquina dividida oscila, e teste que oscila deixa de
 * ser lido.
 */
const ROUNDS = 10
const REQUESTS_PER_ROUND = 1_000
const WARM_UP = 1_000

const provider = await createFakeProvider((_request, response) => response.end('{}'))
/* `node:http`, e nao `fetch`: o cliente da medida nao pode ser medido junto. */
const agent = new Agent({ keepAlive: true })

function timeOf(url: string): Promise<number> {
  const startedAt = performance.now()
  return new Promise((resolve, reject) => {
    get(url, { agent }, (response) => {
      response.resume()
      response.on('end', () => resolve(performance.now() - startedAt))
    }).on('error', reject)
  })
}

async function lookupProvider(): Promise<unknown> {
  return (await fetch(provider.url)).json()
}

async function round(app: FastifyInstance, requests: number): Promise<number[]> {
  app.get('/clientes/:id', () => traced(lookupProvider)())
  const url = await app.listen({ port: 0, host: '127.0.0.1' })
  const times: number[] = []
  for (let index = 0; index < requests; index += 1) times.push(await timeOf(`${url}/clientes/1`))
  await app.close()
  return times
}

async function measuredRound(redis: Redis, requests: number): Promise<number[]> {
  const monitor = await createPerformanceMonitor({
    service: 'api',
    dsn: FAKE_DSN,
    environment: 'staging',
    release: undefined,
    tracesSampleRate: '1',
    store: redis,
    log: () => undefined,
    transport: createCapturingTransport().transport,
    /* Dezenas de gravacoes por rodada, e nao uma a cada 15 s. */
    flushEveryMs: 50,
  })
  const app = Fastify()
  registerPerformance(app, monitor)
  const times = await round(app, requests)
  await monitor.close(1_000)
  return times
}

const at = (times: readonly number[], percentile: number): number =>
  [...times].sort((a, b) => a - b)[Math.ceil(times.length * percentile) - 1] ?? 0

const keyPrefix = `medida-${process.pid}:`
const redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379/3', { keyPrefix })
await round(Fastify(), WARM_UP)
await measuredRound(redis, WARM_UP)

const without: number[] = []
const withMonitor: number[] = []
for (let index = 0; index < ROUNDS; index += 1) {
  without.push(...(await round(Fastify(), REQUESTS_PER_ROUND)))
  withMonitor.push(...(await measuredRound(redis, REQUESTS_PER_ROUND)))
}

for (const [label, percentile] of [
  ['p50', 0.5],
  ['p95', 0.95],
  ['p99', 0.99],
] as const) {
  const [before, after] = [at(without, percentile), at(withMonitor, percentile)]
  console.info(
    `${label}\tsem ${before.toFixed(2)} ms\tcom ${after.toFixed(2)} ms\tsoma ${(after - before).toFixed(2)} ms`,
  )
}

for (const key of await redis.keys(`${keyPrefix}*`)) await redis.del(key.slice(keyPrefix.length))
redis.disconnect()
agent.destroy()
await provider.close()
