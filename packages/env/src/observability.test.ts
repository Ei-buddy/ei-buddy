import { describe, expect, it } from 'vitest'
import { sentryEnvironment } from './observability.js'
import { loadWorkerEnv } from './worker.js'

const base = { NODE_ENV: 'production', REDIS_URL: 'redis://localhost:6379' }

describe('envio de erros', () => {
  it('sobe sem nenhuma das variaveis, e vazio conta como ausente', () => {
    for (const vazias of [
      {},
      {
        SENTRY_DSN: '',
        SENTRY_ENVIRONMENT: ' ',
        DEPLOY_TAG: '',
        SENTRY_TRACES_SAMPLE_RATE: '',
        DISCORD_ALERTS_WEBHOOK_URL: '',
        SENTRY_ORG_SLUG: ' ',
      },
    ]) {
      const env = loadWorkerEnv({ ...base, ...vazias })
      expect(env.SENTRY_DSN).toBeUndefined()
      expect(env.DEPLOY_TAG).toBeUndefined()
      expect(env.SENTRY_TRACES_SAMPLE_RATE).toBeUndefined()
      expect(env.DISCORD_ALERTS_WEBHOOK_URL).toBeUndefined()
      expect(env.SENTRY_ORG_SLUG).toBeUndefined()
      expect(sentryEnvironment(env)).toBe('production')
    }
  })

  it('chave que nao serve nao derruba o processo', () => {
    expect(() => loadWorkerEnv({ ...base, SENTRY_DSN: 'qualquer coisa' })).not.toThrow()
    expect(() => loadWorkerEnv({ ...base, DISCORD_ALERTS_WEBHOOK_URL: 'x' })).not.toThrow()
    expect(() => loadWorkerEnv({ ...base, SENTRY_TRACES_SAMPLE_RATE: '10%' })).not.toThrow()
  })

  /* A VM de dev roda com NODE_ENV=production. */
  it('o ambiente do servidor vence o NODE_ENV', () => {
    expect(sentryEnvironment(loadWorkerEnv({ ...base, SENTRY_ENVIRONMENT: 'dev' }))).toBe('dev')
  })

  it('ambiente desconhecido cai no mais restrito, em vez de derrubar', () => {
    const env = loadWorkerEnv({ ...base, NODE_ENV: 'development', SENTRY_ENVIRONMENT: 'prod' })
    expect(sentryEnvironment(env)).toBe('production')
  })
})
