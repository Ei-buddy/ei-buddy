import { describe, expect, it } from 'vitest'
import { loadApiEnv } from './api.js'
import { loadWorkerEnv } from './worker.js'

const api = {
  NODE_ENV: 'test',
  API_URL: 'http://localhost:3333',
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
  JWT_SECRET: 'segredo',
}
const worker = { NODE_ENV: 'test', REDIS_URL: 'redis://localhost:6379' }

describe.each([
  ['api', (over: Record<string, string | undefined>) => loadApiEnv({ ...api, ...over })],
  ['worker', (over: Record<string, string | undefined>) => loadWorkerEnv({ ...worker, ...over })],
])('PROVIDER_FAULTS na %s — NR-422', (_app, load) => {
  it('so `1` liga', () => {
    expect(load({ PROVIDER_FAULTS: '1' }).PROVIDER_FAULTS).toBe(true)
  })

  it.each([undefined, '', ' ', '0', 'true', 'on', '11', 'lixo'])(
    '%j nao liga, e nao impede de subir nem em producao',
    (value) => {
      expect(load({ PROVIDER_FAULTS: value }).PROVIDER_FAULTS).toBe(false)
      const production = { NODE_ENV: 'production', PROVIDER_FAULTS: value }
      expect(load(production).PROVIDER_FAULTS).toBe(false)
    },
  )

  it('em producao, ligada, o processo nao sobe', () => {
    expect(() => load({ NODE_ENV: 'production', PROVIDER_FAULTS: '1' })).toThrow(
      /PROVIDER_FAULTS: nao pode ser ligada em producao/,
    )
  })
})
